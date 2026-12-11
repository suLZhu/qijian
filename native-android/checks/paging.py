"""Exercise the exact native schema and keyset selection with real SQLite."""
import sqlite3, re
from pathlib import Path

repo = Path(__file__).resolve().parents[1]
source = next(repo.glob("app/src/main/java/**/NativeStore.java")).read_text()
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=ON")
for sql in re.findall(r'db\.execSQL\("(CREATE [^"]+)"\)', source):
    db.execute(sql)

for owner in ("assistant-yanweixi", "assistant-yanshuo"):
    db.execute("INSERT INTO chats VALUES(?,?,?,?)",(owner,"thread","旧会话",1))
    db.executemany("INSERT INTO messages(owner,thread,id,at,role,body,imported) VALUES(?,?,?,?,?,?,1)",
        [(owner,"thread",f"m{i}",i//3,"user",f"{owner}:{i}") for i in range(3030)])

sql = re.search(r'String sql="(SELECT seq[^"]+)"',source).group(1)
before = re.search(r'if\(before!=null\)\{sql\+="([^"]+)"',source).group(1)
sort = re.search(r'sql\+="( ORDER BY at DESC,seq DESC LIMIT \?)"',source).group(1)
owner = "assistant-yanweixi"
cursor = None
order = []
visited = set()
while True:
    params = [owner,"thread"]
    if cursor:
        params += [cursor[1],cursor[1],cursor[0]]
    window = db.execute(sql+(before if cursor else "")+sort,params+[31]).fetchall()
    if not window: break
    page = window[:30]
    assert all(row[3].startswith(owner) and row[0] not in visited for row in page)
    visited.update(row[0] for row in page)
    order.extend(int(row[3].rsplit(":",1)[1]) for row in page)
    cursor = page[-1]
assert order == list(range(3029,-1,-1))
assert any("messages_page" in row[3] for row in db.execute("EXPLAIN QUERY PLAN "+sql+sort,[owner,"thread",31]))
print("PASS: indexed 30-row pages across 3030 records, no repeated or mixed-assistant messages")
