package com.sulzhu.qijian.nativeprobe;

import org.json.JSONArray;
import org.json.JSONObject;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

final class NativeImport {
    static final int MAX_FILE=32*1024*1024, MAX_MESSAGE=120*1024;
    interface Target {
        void thread(String owner,String thread,String title,long at);
        boolean message(String owner,String thread,String id,long at,String role,String text);
    }
    record Result(int newMessages,int duplicateMessages,int skipped,int threads) {}
    static String readBounded(InputStream in,int limit) throws IOException{
        ByteArrayOutputStream out=new ByteArrayOutputStream();
        byte[] buffer=new byte[8192];
        int count,total=0;
        while((count=in.read(buffer))!=-1){
            if(count>limit-total)throw new IOException("文件超过本原生验证版的读取上限");
            out.write(buffer,0,count);total+=count;
        }
        String text=new String(out.toByteArray(),StandardCharsets.UTF_8);
        return text.startsWith("\uFEFF")?text.substring(1):text;
    }
    static JSONObject object(Object value) throws Exception{
        if(value instanceof JSONObject x)return x;
        if(value instanceof String s&&!s.isEmpty())return new JSONObject(s);
        return null;
    }
    static Result importChats(String raw,Target dest) throws Exception{
        JSONObject root=new JSONObject(raw);
        JSONObject data=root.optJSONObject("data");
        JSONObject local=data==null?null:data.optJSONObject("local");
        if(data!=null&&!"qijian".equals(root.optString("app")))throw new IOException("不是栖间备份");
        JSONObject payload=root.optJSONObject("payload");
        JSONObject fixed=payload==null?null:payload.optJSONObject("chat");
        JSONObject state=fixed!=null?fixed:root;
        JSONObject entries=local==null?state.optJSONObject("conversations"):object(local.opt("ai-home.conversations"));
        JSONObject legacy=local==null?state.optJSONObject("messages"):object(local.opt("ai-home.messages"));
        if(entries==null&&legacy==null)throw new IOException("此文件没有可识别的栖间聊天记录");
        int added=0,duplicate=0,skipped=0,threads=0;
        for(String owner:new String[]{NativeStore.YAN,NativeStore.SHUO}){
            JSONArray sessions=entries==null?null:entries.optJSONArray(owner);
            if(sessions==null&&legacy!=null&&legacy.optJSONArray(owner)!=null){
                sessions=new JSONArray().put(new JSONObject().put("id","legacy-"+owner).put("title","旧聊天").put("messages",legacy.optJSONArray(owner)));
            }
            if(sessions==null)continue;
            for(int j=0;j<sessions.length();j++){
                JSONObject session=sessions.optJSONObject(j);
                if(session==null) {skipped++;continue;}
                String id=session.optString("id","");
                JSONArray items=session.optJSONArray("messages");
                if(id.isEmpty()||id.length()>512||items==null){skipped++;continue;}
                String title=session.optString("title","旧会话");
                if(title.length()>256)title=title.substring(0,256);
                dest.thread(owner,id,title,NativeStore.epoch(session.opt("updatedAt"),0));threads++;
                for(int k=0;k<items.length();k++){
                    JSONObject item=items.optJSONObject(k);
                    if(item==null){skipped++;continue;}
                    String role=item.optString("role"),text=item.optString("content",""),mid=item.optString("id","");
                    if(!role.equals("user")&&!role.equals("assistant")){skipped++;continue;}
                    if(text.trim().isEmpty()&&item.optJSONArray("attachments")!=null)text="［此验证版不读取聊天附件］";
                    if(text.length()>MAX_MESSAGE)throw new IOException("备份中有超长的单条消息，本次导入已取消");
                    if(mid.isEmpty())mid="legacy-row-"+k;
                    if(mid.length()>512)throw new IOException("消息编号异常，本次导入已取消");
                    if(dest.message(owner,id,mid,NativeStore.epoch(item.opt("at"),k),role,text))added++;
                    else duplicate++;
                }
            }
        }
        if(threads==0)throw new IOException("没有找到晏未晞或言朔的栖间会话");
        return new Result(added,duplicate,skipped,threads);
    }
}
