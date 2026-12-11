package com.sulzhu.qijian.nativeprobe;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.database.sqlite.SQLiteDatabase;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.widget.*;
import java.net.URL;
import java.text.DateFormat;
import java.util.Date;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {
    private static final int BG=0xfff7f3ec,INK=0xff342e28,MUTED=0xff756a5f,LINE=0xffded3c4;
    private final ExecutorService io=Executors.newSingleThreadExecutor(),net=Executors.newSingleThreadExecutor();
    private NativeStore store;
    private LinearLayout root,rows,older;
    private ScrollView log;
    private EditText draft;
    private Button send;
    private int scene=0;
    private String owner,thread;
    private NativeStore.Position anchor;
    private final java.util.ArrayList<NativeStore.Position> pages=new java.util.ArrayList<>();
    private boolean more,pageBusy,requestActive,closing;
    private String relay="",model="",secret="";
    private static final int PICK=10;
    @Override public void onCreate(Bundle state){super.onCreate(state);store=new NativeStore(getApplicationContext());home();}
    @Override protected void onDestroy(){
        closing=true;
        io.execute(()->store.close());io.shutdown();net.shutdownNow();
        secret="";
        super.onDestroy();
    }
    private void ui(Runnable next){runOnUiThread(()->{if(!closing&&!isFinishing())next.run();});}
    private int dp(float n){return Math.round(n*getResources().getDisplayMetrics().density);}
    private TextView text(String s,int sp,int color){var v=new TextView(this);v.setText(s);v.setTextSize(sp);v.setTextColor(color);return v;}
    private GradientDrawable edge(int color,int radius,boolean border){
        GradientDrawable g=new GradientDrawable();g.setColor(color);g.setCornerRadius(dp(radius));
        if(border)g.setStroke(dp(1),LINE);return g;
    }
    private Button button(String s,Runnable tap) {
        Button b=new Button(this);b.setAllCaps(false);b.setText(s);b.setTextSize(14);b.setTextColor(INK);
        b.setBackground(edge(0xfffdfaf5,12,true));b.setPadding(dp(12),dp(9),dp(12),dp(9));
        b.setMinHeight(dp(44));b.setOnClickListener(v->tap.run());return b;
    }
    private LinearLayout column(){LinearLayout v=new LinearLayout(this);v.setOrientation(LinearLayout.VERTICAL);return v;}
    private LinearLayout row(){LinearLayout v=new LinearLayout(this);v.setGravity(Gravity.CENTER_VERTICAL);return v;}
    private void add(LinearLayout base,View v,int height,int top){
        var lp=new LinearLayout.LayoutParams(-1,height<0?height:dp(height));lp.topMargin=dp(top);base.addView(v,lp);
    }
    private void screen(){
        scene++;root=column();root.setBackgroundColor(BG);root.setPadding(dp(16),dp(12),dp(16),dp(14));setContentView(root);
    }
    private void title(String title,Runnable back){
        var bar=row();
        if(back!=null){var b=button("返回",back);bar.addView(b,new LinearLayout.LayoutParams(-2,dp(42)));}
        var h=text(title,23,INK);h.setTypeface(null,Typeface.BOLD);
        var lp=new LinearLayout.LayoutParams(0,-2,1);lp.leftMargin=dp(back==null?0:12);bar.addView(h,lp);
        add(root,bar,48,0);
    }
    private String name(String id){return NativeStore.SHUO.equals(id)?"言朔":"晏未晞";}
    private void home(){
        owner=thread=null;screen();title("栖间",null);
        add(root,text("原生验证版 · 和旧栖间分开安装",13,MUTED),-2,1);
        add(root,window(NativeStore.YAN,"靠窗 · 看晚风",0xffe5e9e0),156,16);
        add(root,window(NativeStore.SHUO,"夜色 · 一盏灯",0xffe2e8ec),111,10);
        add(root,button("导入栖间聊天备份",this::pick),44,18);
        add(root,button("配置文字模型",this::settings),44,8);
        add(root,text("只验证文字聊天。附件、主题和 Latent 尚未接入。",12,MUTED),-2,12);
    }
    private View window(String id,String subtitle,int tint){
        LinearLayout v=column();v.setGravity(Gravity.BOTTOM);v.setPadding(dp(16),dp(10),dp(16),dp(16));
        GradientDrawable curve=edge(tint,18,true);curve.setCornerRadii(new float[]{dp(34),dp(34),dp(34),dp(34),dp(16),dp(16),dp(16),dp(16)});
        v.setBackground(curve);var label=text(name(id),23,INK);label.setTypeface(null,Typeface.BOLD);v.addView(label);
        add(v,text(subtitle,13,MUTED),-2,5);v.setContentDescription("打开"+name(id)+"的会话");v.setFocusable(true);v.setOnClickListener(x->threads(id));return v;
    }
    private void threads(String id){
        owner=id;thread=null;screen();title(name(id),this::home);
        add(root,button("＋ 新会话",()->{
            int token=scene;
            io.execute(()->{try{String key=store.newThread(id);ui(()->{if(scene==token)chat(id,key,"新会话");});}catch(Exception e){ui(()->toast("无法新建会话"));}});
        }),44,9);
        ScrollView sv=new ScrollView(this);LinearLayout list=column();sv.addView(list);root.addView(sv,new LinearLayout.LayoutParams(-1,0,1));
        int token=scene;
        io.execute(()->{try{
            List<NativeStore.Thread> chats=store.threads(id);
            ui(()->{
                if(scene!=token)return;
                if(chats.isEmpty())add(list,text("还没有会话。可以新建，也可以回首页导入。",14,MUTED),-2,14);
                for(var item:chats)add(list,button(item.title(),()->chat(id,item.id(),item.title())),50,8);
            });
        }catch(Exception e){ui(()->toast("无法读取会话列表"));}});
    }
    private void chat(String id,String key,String label){
        owner=id;thread=key;screen();title(label,()->threads(id));more=true;pageBusy=false;anchor=null;pages.clear();pages.add(null);
        log=new ScrollView(this);log.setFillViewport(false);var content=column();older=column();rows=column();content.addView(older);content.addView(rows);log.addView(content);
        root.addView(log,new LinearLayout.LayoutParams(-1,0,1));
        var compose=row();draft=new EditText(this);draft.setTextSize(16);draft.setHint("写一句…");draft.setMinLines(1);draft.setMaxLines(4);draft.setGravity(Gravity.CENTER_VERTICAL);
        draft.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_MULTI_LINE);draft.setBackground(edge(0xfffffdf9,12,true));draft.setPadding(dp(12),dp(8),dp(12),dp(8));
        compose.addView(draft,new LinearLayout.LayoutParams(0,-2,1));
        send=button(requestActive?"等待中":"发送",()->send(id,key));send.setEnabled(!requestActive);
        var b=new LinearLayout.LayoutParams(-2,dp(44));b.leftMargin=dp(8);compose.addView(send,b);add(root,compose,-2,8);
        load(0);
    }
    private void load(int direction){
        if(pageBusy||thread==null||(direction<0&&(!more||anchor==null))||(direction>0&&pages.size()<2))return;
        int token=scene;String who=owner,key=thread;
        NativeStore.Position before=direction<0?anchor:(direction>0?pages.get(pages.size()-2):null);
        pageBusy=true;
        io.execute(()->{try{
            List<NativeStore.Msg> messages=store.page(who,key,before,31,false);
            ui(()->{
                if(scene!=token)return;
                if(direction<0)pages.add(before);
                else if(direction>0)pages.remove(pages.size()-1);
                else {pages.clear();pages.add(null);}
                pageBusy=false;more=messages.size()>30;
                List<NativeStore.Msg> visible=more?messages.subList(1,messages.size()):messages;
                anchor=visible.isEmpty()?null:new NativeStore.Position(visible.get(0).at(),visible.get(0).seq());
                rows.removeAllViews();
                for(var message:visible)rows.addView(bubble(message));
                older.removeAllViews();
                if(more)add(older,button("更早的 30 条",()->load(-1)),40,5);
                if(pages.size()>1)add(older,button("更新的 30 条",()->load(1)),40,5);
                log.post(()->{if(scene==token){if(direction==0)log.fullScroll(View.FOCUS_DOWN);else log.scrollTo(0,0);}});
            });
        }catch(Exception e){ui(()->{if(scene==token){pageBusy=false;toast("无法读取这一页");}});}});
    }
    private View bubble(NativeStore.Msg m){
        var wrap=column();wrap.setPadding(0,dp(7),0,dp(7));
        boolean mine="user".equals(m.role());
        var date=text((mine?"我":name(owner))+" · "+(m.at()>86400000L?DateFormat.getDateTimeInstance(DateFormat.SHORT,DateFormat.SHORT).format(new Date(m.at())):"旧消息"),11,MUTED);
        wrap.addView(date);var body=text(m.body(),16,INK);body.setLineSpacing(dp(3),1f);
        body.setPadding(dp(10),dp(7),dp(10),dp(7));body.setBackground(edge(mine?0xffefe8dc:0xfffaf7f1,12,false));
        body.setTextIsSelectable(true);
        add(wrap,body,-2,3);return wrap;
    }
    private void pick(){
        Intent intent=new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);intent.setType("*/*");
        startActivityForResult(intent,PICK);
    }
    @Override protected void onActivityResult(int code,int result,Intent data){
        super.onActivityResult(code,result,data);
        if(code!=PICK||result!=RESULT_OK||data==null||data.getData()==null)return;
        Uri file=data.getData();
        new AlertDialog.Builder(this).setTitle("导入聊天副本")
            .setMessage("只导入晏未晞和言朔的会话与文字；不读写原安装的数据，不导入模型密钥、记忆或附件。验证版上限 32 MB。")
            .setNegativeButton("取消",null).setPositiveButton("导入",(d,w)->importFile(file)).show();
    }
    private void importFile(Uri uri){
        toast("正在导入，请稍等…");
        io.execute(()->{
            try(var in=getContentResolver().openInputStream(uri)){
                if(in==null)throw new java.io.IOException("文件无法读取");
                String backup=NativeImport.readBounded(in,NativeImport.MAX_FILE);
                SQLiteDatabase db=store.getWritableDatabase();
                NativeImport.Result result;
                db.beginTransaction();
                try{
                    result=NativeImport.importChats(backup,new NativeImport.Target(){
                        public void thread(String id,String key,String title,long at){store.thread(db,id,key,title,at);}
                        public boolean message(String id,String key,String msg,long at,String role,String body){return store.add(db,id,key,msg,at,role,body,true);}
                    });
                    db.setTransactionSuccessful();
                }finally{db.endTransaction();}
                ui(()->new AlertDialog.Builder(this).setTitle("已导入到原生验证版")
                    .setMessage(result.threads()+" 个会话，新增 "+result.newMessages()+" 条，跳过重复 "+result.duplicateMessages()+" 条；未支持的记录 "+result.skipped()+" 条。")
                    .setPositiveButton("回双窗",(z,w)->home()).show());
            }catch(Exception e){
                ui(()->new AlertDialog.Builder(this).setTitle("未导入")
                    .setMessage(e instanceof java.io.IOException?e.getMessage():"文件格式无法读取；现有记录没有被覆盖。").setPositiveButton("好",null).show());
            }
        });
    }
    private EditText field(String hint,String value,boolean password){
        EditText edit=new EditText(this);edit.setSingleLine(true);edit.setHint(hint);edit.setText(value);edit.setTextSize(15);
        if(password){edit.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_PASSWORD);edit.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);}
        return edit;
    }
    private void settings(){
        LinearLayout form=column();form.setPadding(dp(20),dp(8),dp(20),0);
        EditText address=field("例如 https://你的中转站/v1",relay,false),id=field("模型名",model,false),key=field("API Key（仅本次运行有效）",secret,true);
        form.addView(address);form.addView(id);form.addView(key);
        add(form,text("发送时仅将当前会话在本验证版中新聊的最近文字发往所填端点。导入的旧记录不会上传。",13,MUTED),-2,8);
        AlertDialog dialog=new AlertDialog.Builder(this).setTitle("配置 OpenAI 兼容接口").setView(form).setNegativeButton("取消",null).setPositiveButton("应用",null).create();
        dialog.setOnShowListener(ignored->dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
            String a=address.getText().toString().trim(),m=id.getText().toString().trim(),k=key.getText().toString().trim();
            try{ModelClient.endpoint(a);if(m.isEmpty()||m.length()>256||k.isEmpty()||k.length()>4096||k.matches("(?s).*[\r\n].*"))throw new Exception();}
            catch(Exception ex){toast("请填写有效的 HTTPS 接口、模型名和 API Key");return;}
            relay=a;model=m;secret=k;dialog.dismiss();toast("已应用，不写入磁盘");
        }));dialog.show();
    }
    private void send(String id,String chatId){
        if(requestActive||draft==null)return;
        String prompt=draft.getText().toString().trim();
        if(prompt.isEmpty())return;
        if(prompt.length()>8000){toast("单条最多 8,000 字符");return;}
        if(secret.isEmpty()){settings();return;}
        final URL url;
        try{url=ModelClient.endpoint(relay);}catch(Exception e){toast("请检查接口地址");return;}
        String modelId=model,token=secret;
        int scope=scene;requestActive=true;
        if(send!=null){send.setEnabled(false);send.setText("等待中");}
        io.execute(()->{
            try{
                List<NativeStore.Msg> context=store.page(id,chatId,null,12,true);
                net.execute(()->{
                    try{
                        String answer=ModelClient.send(url,token,modelId,context,prompt);
                        io.execute(()->{
                            try{store.saveTurn(id,chatId,prompt,answer);ui(()->finishTurn(scope,prompt,null));}
                            catch(Exception e){ui(()->finishTurn(scope,prompt,"回复已收到但未能保存，本地记录未覆盖"));}
                        });
                    }catch(Exception e){ui(()->finishTurn(scope,prompt,e instanceof java.io.IOException&&e.getMessage()!=null&&e.getMessage().startsWith("HTTP")?e.getMessage():"没收到回复，草稿已保留"));}
                });
            }catch(Exception e){ui(()->finishTurn(scope,prompt,"无法读取当前会话"));}
        });
    }
    private void finishTurn(int scope,String prompt,String error){
        requestActive=false;
        if(thread!=null&&send!=null){send.setEnabled(true);send.setText("发送");}
        if(scene!=scope){toast(error==null?"回复已存入原会话":error);return;}
        if(error!=null){toast(error);return;}
        if(draft.getText().toString().trim().equals(prompt))draft.setText("");
        load(0);
    }
    private void toast(String s){Toast.makeText(this,s,Toast.LENGTH_LONG).show();}
    @Override public void onBackPressed(){if(thread!=null&&owner!=null)threads(owner);else if(owner!=null)home();else super.onBackPressed();}
}
