package com.sulzhu.aihome;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;

/** java ... CallAudioBufferCheck, after compiling with CallAudioBuffer.java. */
public final class CallAudioBufferCheck {
    private static void check(boolean result,String message){if(!result)throw new AssertionError(message);}
    public static void main(String[] args){
        final short[] quiet=new short[320],voice=new short[320];
        Arrays.fill(quiet,(short)120);Arrays.fill(voice,(short)1400);
        CallAudioBuffer buf=new CallAudioBuffer();
        for(int f=0;f<1100;f++)buf.append(quiet,quiet.length,f*20L);
        check(!buf.ready(22_000),"silence sent automatically");
        check(buf.wav(false,22_000)==null,"silence produced an automatic turn");
        byte[] manual=buf.wav(true,22_000);
        check(manual.length==44+CallAudioBuffer.LIMIT*2,"unbounded buffer");
        ByteBuffer wave=ByteBuffer.wrap(manual).order(ByteOrder.LITTLE_ENDIAN);
        check(wave.getInt(24)==16_000&&wave.getShort(22)==1&&wave.getShort(34)==16&&wave.getShort(44)==120,"invalid PCM WAV");
        for(int f=1100;f<1105;f++)buf.append(voice,voice.length,f*20L);
        for(int f=1105;f<1154;f++)buf.append(quiet,quiet.length,f*20L);
        check(buf.ready(23_060),"utterance not recognized after pause");
        byte[] auto=buf.wav(false,23_060);
        check(auto!=null&&auto.length<manual.length,"automatic turn uploaded old silence");
        check(new CallAudioBuffer().wav(true,0)==null,"empty manual handoff generated audio");
        // During playback, residual quiet speech/short clicks do not barge in.
        CallAudioBuffer barge=new CallAudioBuffer();
        short[] strong=new short[320],echo=new short[320];
        Arrays.fill(strong,(short)3200);Arrays.fill(echo,(short)1000);
        for(int f=0;f<100;f++)barge.appendOverReply(echo,320,f*20L,true);
        check(!barge.heardVoice(),"speaker leak interrupted reply");
        for(int f=100;f<105;f++)barge.appendOverReply(strong,320,f*20L,true);
        barge.appendOverReply(quiet,320,2100,true);
        check(!barge.heardVoice(),"short click interrupted reply");
        for(int f=106;f<118;f++)barge.appendOverReply(strong,320,f*20L,true);
        check(barge.heardVoice(),"sustained near speech did not interrupt");
        for(int f=118;f<120;f++)barge.append(voice,320,f*20L);
        for(int f=120;f<170;f++)barge.append(quiet,320,f*20L);
        check(barge.ready(3400),"interruption did not continue into next normal utterance");
        byte[] follow=barge.wav(false,3400);
        ByteBuffer spoken=ByteBuffer.wrap(follow).order(ByteOrder.LITTLE_ENDIAN);
        boolean retained=false;for(int i=44;i<follow.length;i+=2)if(spoken.getShort(i)==3200){retained=true;break;}
        check(retained,"first interrupt syllables lost");
        barge.reset();check(!barge.heardVoice()&&!barge.ready(10000)&&barge.wav(true,10000)==null,"old turn retained after reset");
        for(int f=0;f<8;f++)barge.appendOverReply(voice,320,f*20L,false);
        check(barge.heardVoice(),"user cannot correct assistant while thinking");
        System.out.println("CallAudioBuffer WAV, rolling limit, quiet/manual and automatic pause verified");
    }
}
