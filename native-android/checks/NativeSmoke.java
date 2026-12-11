package com.sulzhu.qijian.nativeprobe;

import org.json.JSONObject;
import org.json.JSONArray;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.*;

public class NativeSmoke {
    static void check(boolean value,String what){if(!value)throw new AssertionError(what);}
    record Entry(String owner,String thread,String id,long at,String role,String text) {}
    static class Table implements NativeImport.Target{
        Map<String,Entry> rows=new LinkedHashMap<>();
        Set<String> threads=new HashSet<>();
        public void thread(String owner,String thread,String title,long at){threads.add(owner+":"+thread);}
        public boolean message(String owner,String thread,String id,long at,String role,String text){
            check(threads.contains(owner+":"+thread),"message ownership");
            return rows.putIfAbsent(owner+":"+thread+":"+id,new Entry(owner,thread,id,at,role,text))==null;
        }
    }
    public static void main(String[] args) throws Exception{
        JSONObject source=new JSONObject();
        for(String owner:new String[]{NativeStore.YAN,NativeStore.SHUO}){
            var items=new JSONArray();
            for(int i=0;i<3030;i++)items.put(new JSONObject().put("id","m"+i).put("at",1796918400000L+i)
                .put("role",i%2==0?"user":"assistant").put("content",owner+"消息"+i));
            items.put(new JSONObject().put("id","tool").put("role","tool").put("content","工具输出不能混入聊天"));
            source.put(owner,new JSONArray().put(new JSONObject().put("id","same-thread-id").put("title","原会话").put("messages",items)));
        }
        String input=new JSONObject().put("app","qijian").put("kind","full").put("data",
            new JSONObject().put("local",new JSONObject().put("ai-home.conversations",source.toString()).put("ai-home.apiKey","不应导入"))).toString();
        var store=new Table();
        var res=NativeImport.importChats(input,store);
        check(res.newMessages()==6060&&res.threads()==2&&res.skipped()==2,"6060 messages imported without crossing assistant scope");
        check(store.rows.get(NativeStore.SHUO+":same-thread-id:m3029").at()==1796918403029L,"timestamps preserved");
        check(NativeImport.importChats(input,store).duplicateMessages()==6060,"retry idempotent");
        check(NativeStore.epoch("2026-12-11T00:00:00Z",0)==1796947200000L,"ISO timestamp");
        try{NativeImport.importChats("{\"app\":\"qijian\",\"data\":{\"local\":{}}}",store);throw new AssertionError("non-chat import");}
        catch(java.io.IOException expected){}
        try{NativeImport.readBounded(new ByteArrayInputStream("12345".getBytes(StandardCharsets.UTF_8)),4);throw new AssertionError("file size limit");}
        catch(java.io.IOException expected){}
        check(ModelClient.endpoint("https://example.invalid/v1/").toString().equals("https://example.invalid/v1/chat/completions"),"endpoint path");
        for(String bad:new String[]{"http://example.invalid/v1","https://name:secret@example.invalid/v1","https://example.invalid/v1?token=secret"}){
            try{ModelClient.endpoint(bad);throw new AssertionError("unsafe endpoint");}catch(java.io.IOException expected){}
        }
        String payload=ModelClient.requestBody("test-model",Arrays.asList(
            new NativeStore.Msg(1,0,"user","历史不会上传",true),new NativeStore.Msg(2,0,"assistant","刚聊的",false)),"测试");
        check(!payload.contains("历史不会上传")&&new JSONObject(payload).getJSONArray("messages").length()==2,"imported chats excluded from outbound model context");
        check(ModelClient.parseAnswer("{\"choices\":[{\"message\":{\"content\":\"测试答复\"}}]}").equals("测试答复"),"provider response format");
        System.out.println("PASS: 6060 messages / two assistants / order / dedupe / invalid file / model request privacy / response parser");
    }
}
