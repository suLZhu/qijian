package com.sulzhu.qijian.nativeprobe;

import org.json.JSONArray;
import org.json.JSONObject;
import java.io.IOException;
import java.net.URL;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.List;
import javax.net.ssl.HttpsURLConnection;

final class ModelClient {
    static URL endpoint(String value) throws Exception{
        URI uri=new URI(value.trim());
        if(!"https".equalsIgnoreCase(uri.getScheme())||uri.getHost()==null||uri.getUserInfo()!=null||uri.getRawQuery()!=null||uri.getFragment()!=null)
            throw new IOException("仅支持 HTTPS，不要在地址里放密钥或参数");
        String path=uri.getRawPath();
        if(path==null||path.isEmpty()||"/".equals(path))throw new IOException("请填包含 /v1 的模型接口地址");
        return (path.endsWith("/chat/completions")?uri:URI.create(uri.toASCIIString().replaceAll("/+$","")+"/chat/completions")).toURL();
    }
    static String requestBody(String model,List<NativeStore.Msg> history,String prompt) throws Exception{
        JSONArray messages=new JSONArray();
        for(NativeStore.Msg row:history)if(!row.imported()) messages.put(new JSONObject().put("role",row.role()).put("content",row.body()));
        messages.put(new JSONObject().put("role","user").put("content",prompt));
        return new JSONObject().put("model",model).put("messages",messages).put("stream",false).toString();
    }
    static String parseAnswer(String response) throws Exception{
        JSONArray choices=new JSONObject(response).optJSONArray("choices");
        JSONObject first=choices==null?null:choices.optJSONObject(0);
        JSONObject message=first==null?null:first.optJSONObject("message");
        String answer=message==null?"":message.optString("content","").trim();
        if(answer.isEmpty()||answer.length()>NativeImport.MAX_MESSAGE)throw new IOException("模型没有返回可显示的文字");
        return answer;
    }
    static String send(URL destination,String key,String model,List<NativeStore.Msg> history,String prompt) throws Exception{
        HttpsURLConnection conn=(HttpsURLConnection)destination.openConnection();
        try{
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);conn.setReadTimeout(60000);
            conn.setRequestMethod("POST");conn.setDoOutput(true);
            conn.setRequestProperty("Authorization","Bearer "+key);conn.setRequestProperty("Content-Type","application/json; charset=utf-8");
            byte[] data=requestBody(model,history,prompt).getBytes(StandardCharsets.UTF_8);
            conn.setFixedLengthStreamingMode(data.length);
            try(var out=conn.getOutputStream()){out.write(data);}
            int status=conn.getResponseCode();
            if(status!=200)throw new IOException(status==401?"HTTP 401：请检查 API Key":status==429?"HTTP 429：请求过于频繁":"模型服务返回 HTTP "+status);
            try(var in=conn.getInputStream()){return parseAnswer(NativeImport.readBounded(in,1024*1024));}
        }finally{conn.disconnect();}
    }
}
