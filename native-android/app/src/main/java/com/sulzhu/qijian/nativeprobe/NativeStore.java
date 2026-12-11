package com.sulzhu.qijian.nativeprobe;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

final class NativeStore extends SQLiteOpenHelper {
    static final String YAN="assistant-yanweixi", SHUO="assistant-yanshuo";
    record Thread(String id,String title) {}
    record Position(long at,long seq) {}
    record Msg(long seq,long at,String role,String body,boolean imported) {}
    NativeStore(Context c){super(c,"qijian-native-chat.db",null,1);setWriteAheadLoggingEnabled(true);}
    @Override public void onConfigure(SQLiteDatabase db){db.setForeignKeyConstraintsEnabled(true);}
    @Override public void onCreate(SQLiteDatabase db){
        db.execSQL("CREATE TABLE chats(owner TEXT NOT NULL,id TEXT NOT NULL,title TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(owner,id))");
        db.execSQL("CREATE TABLE messages(seq INTEGER PRIMARY KEY, owner TEXT NOT NULL,thread TEXT NOT NULL,id TEXT NOT NULL,at INTEGER NOT NULL,role TEXT NOT NULL,body TEXT NOT NULL,imported INTEGER NOT NULL,UNIQUE(owner,thread,id),FOREIGN KEY(owner,thread) REFERENCES chats(owner,id))");
        db.execSQL("CREATE INDEX messages_page ON messages(owner,thread,at DESC,seq DESC)");
        db.execSQL("CREATE INDEX chats_owner ON chats(owner,updated DESC)");
    }
    @Override public void onUpgrade(SQLiteDatabase db,int oldVersion,int version){throw new IllegalStateException("数据版本不兼容");}
    void thread(SQLiteDatabase db,String owner,String id,String title,long at){
        ContentValues row=new ContentValues();row.put("owner",owner);row.put("id",id);row.put("title",title);row.put("updated",at);
        db.insertWithOnConflict("chats",null,row,SQLiteDatabase.CONFLICT_IGNORE);
    }
    boolean add(SQLiteDatabase db,String owner,String thread,String id,long at,String role,String body,boolean imported){
        ContentValues row=new ContentValues();row.put("owner",owner);row.put("thread",thread);row.put("id",id);row.put("at",at);row.put("role",role);row.put("body",body);row.put("imported",imported?1:0);
        long seq=db.insertWithOnConflict("messages",null,row,SQLiteDatabase.CONFLICT_IGNORE);
        if(seq<0)return false;
        db.execSQL("UPDATE chats SET updated=MAX(updated,?) WHERE owner=? AND id=?",new Object[]{at,owner,thread});
        return true;
    }
    void saveTurn(String owner,String thread,String prompt,String answer){
        SQLiteDatabase db=getWritableDatabase();
        db.beginTransaction();
        try{
            long now=System.currentTimeMillis();
            add(db,owner,thread,UUID.randomUUID().toString(),now,"user",prompt,false);
            add(db,owner,thread,UUID.randomUUID().toString(),now+1,"assistant",answer,false);
            db.setTransactionSuccessful();
        }finally{db.endTransaction();}
    }
    String newThread(String owner){
        String id=UUID.randomUUID().toString();thread(getWritableDatabase(),owner,id,"新会话",System.currentTimeMillis());return id;
    }
    List<Thread> threads(String owner){
        var out=new ArrayList<Thread>();
        try(Cursor c=getReadableDatabase().rawQuery("SELECT id,title FROM chats WHERE owner=? ORDER BY updated DESC,id LIMIT 300",new String[]{owner})){
            while(c.moveToNext())out.add(new Thread(c.getString(0),c.getString(1)));
        }
        return out;
    }
    List<Msg> page(String owner,String id,Position before,int limit,boolean sentOnly){
        var out=new ArrayList<Msg>();
        var args=new ArrayList<String>(java.util.Arrays.asList(owner,id));
        String sql="SELECT seq,at,role,body,imported FROM messages WHERE owner=? AND thread=?";
        if(sentOnly)sql+=" AND imported=0";
        if(before!=null){sql+=" AND (at<? OR (at=? AND seq<?))";args.add(""+before.at());args.add(""+before.at());args.add(""+before.seq());}
        sql+=" ORDER BY at DESC,seq DESC LIMIT ?";
        args.add(""+Math.min(41,Math.max(1,limit)));
        try(Cursor c=getReadableDatabase().rawQuery(sql,args.toArray(new String[0]))){
            while(c.moveToNext())out.add(new Msg(c.getLong(0),c.getLong(1),c.getString(2),c.getString(3),c.getInt(4)==1));
        }
        java.util.Collections.reverse(out);
        return out;
    }
    static long epoch(Object raw,long fallback){
        if(raw instanceof Number n&&n.longValue()>=0)return n.longValue();
        if(raw instanceof String s)try{return Instant.parse(s).toEpochMilli();}catch(Exception ignored){}
        return fallback;
    }
}
