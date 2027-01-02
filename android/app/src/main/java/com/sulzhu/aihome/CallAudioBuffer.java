package com.sulzhu.aihome;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/** PCM for one utterance. Silence/pre-roll stays bounded in RAM, including while the other side speaks. */
final class CallAudioBuffer {
    static final int RATE = 16000;
    static final int LIMIT = RATE * 20;
    private final short[] ring = new short[LIMIT];
    private int length, next, loudFrames;
    private long speechAt = -1, lastVoice = -1;
    void reset() { length=next=loudFrames=0;speechAt=lastVoice=-1; }
    boolean heardVoice() { return speechAt>=0; }
    void append(short[] data, int count, long now) { append(data,count,now,.018,3); }
    // Require sustained residual speech while playing audio; a tap or echo burst
    // must not abort the model. VOICE_COMMUNICATION/AEC handles acoustic echo.
    void appendOverReply(short[] data,int count,long now,boolean playing) {
        append(data,count,now,playing?.040:.025,playing?12:8);
    }
    private void append(short[] data, int count, long now,double threshold,int minFrames) {
        double energy = 0;
        for (int i=0;i<count;i++) {
            short sample=data[i];
            ring[next]=sample;
            next=(next+1)%LIMIT;
            length=Math.min(length+1,LIMIT);
            energy+=(double)sample*sample;
        }
        // Reject one-click noise and leave a second of trailing pause.
        if (count>0 && Math.sqrt(energy/count)/32768 >= threshold) {
            if (++loudFrames>=minFrames || speechAt>=0) {
                if (speechAt<0) speechAt=now;
                lastVoice=now;
            }
        } else loudFrames=0;
    }
    boolean ready(long now) {
        long silence=lastVoice-speechAt<1200?850:620;
        return speechAt>=0 && (now-lastVoice>=silence || now-speechAt>=19000);
    }
    byte[] wav(boolean manual, long now) {
        int n=manual?length:Math.min(length,(int)Math.min(LIMIT,(now-speechAt+450)*RATE/1000));
        if ((!manual && speechAt<0) || n<RATE/5) return null;
        ByteBuffer wav=ByteBuffer.allocate(44+n*2).order(ByteOrder.LITTLE_ENDIAN);
        wav.put(new byte[]{'R','I','F','F'}).putInt(36+n*2).put(new byte[]{'W','A','V','E','f','m','t',' '})
            .putInt(16).putShort((short)1).putShort((short)1).putInt(RATE).putInt(RATE*2).putShort((short)2)
            .putShort((short)16).put(new byte[]{'d','a','t','a'}).putInt(n*2);
        int start=(next-n+LIMIT)%LIMIT;
        for (int i=0;i<n;i++) wav.putShort(ring[(start+i)%LIMIT]);
        return wav.array();
    }
}
