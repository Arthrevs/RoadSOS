package in.roadsos.fieldtest;

import android.app.*;
import android.content.*;
import android.os.Build;
import android.telephony.SmsMessage;
import java.util.*;
import org.json.JSONArray;

// Explicit private receiver. Unknown, late or incomplete reports never count as delivery.
public final class SmsReceipt extends BroadcastReceiver {
    static final SmsReceipt.Batch trip = new Batch("trip");
    static final SmsReceipt.Batch direct = new Batch("direct");
    static final class Batch {
        final String channel;
        String id;
        int parts;
        final Map<String,int[]> records = new LinkedHashMap<>();
        Batch(String channel) { this.channel = channel; }
        synchronized void reset(int count) {
            records.clear(); parts = count; id = UUID.randomUUID().toString();
        }
        synchronized ArrayList<PendingIntent> intents(Context c, String number, boolean delivery) {
            records.putIfAbsent(number, new int[parts]);
            ArrayList<PendingIntent> list = new ArrayList<>();
            for(int i=0;i<parts;i++) {
                Intent intent = new Intent(c, SmsReceipt.class)
                    .setAction(channel+"."+id+"."+records.size()+"."+i+"."+delivery)
                    .putExtra("channel",channel).putExtra("id",id).putExtra("number",number)
                    .putExtra("index",i).putExtra("delivery",delivery);
                int flags = delivery ? (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0) : PendingIntent.FLAG_IMMUTABLE;
                list.add(PendingIntent.getBroadcast(c,i,intent,flags));
            }
            return list;
        }
        synchronized void failed(String number) { if(records.containsKey(number)) Arrays.fill(records.get(number),-1); }
        synchronized String status(int[] record) {
            int pending=0, sent=0, failed=0;
            for(int state:record) {
                if(state==0) pending++;
                if(state==1) sent++;
                if(state<0) failed++;
            }
            if(failed>0) return failed==record.length?"failed":"partial";
            if(pending>0) return "queued";
            return sent>0?"sent":"delivered";
        }
        synchronized JSONArray rows() {
            JSONArray out = new JSONArray();
            for(int[] record:records.values()) out.put(status(record));
            return out;
        }
        synchronized String overall() {
            String all=null;
            for(int[] record:records.values()) {
                String state=status(record);
                if(all!=null && !all.equals(state)) return "partial";
                all=state;
            }
            return all==null?"failed":all;
        }
        synchronized void accept(Intent intent, boolean ok) {
            if(id==null || !id.equals(intent.getStringExtra("id"))) return;
            int[] record=records.get(intent.getStringExtra("number"));
            int i=intent.getIntExtra("index",-1);
            if(record==null || i<0 || i>=parts || record[i]<0 || record[i]==2) return;
            if(intent.getBooleanExtra("delivery",false)) {
                // A 3GPP status report may also mean temporary failure or expiry.
                if(!ok || !"3gpp".equals(intent.getStringExtra("format"))) return;
                try {
                    SmsMessage msg=SmsMessage.createFromPdu(intent.getByteArrayExtra("pdu"),"3gpp");
                    if(msg==null || !msg.isStatusReportMessage()) return;
                    if(msg.getStatus()==0) record[i]=2;
                    else if(msg.getStatus()>=64 && msg.getStatus()<128) record[i]=-1;
                } catch(RuntimeException ignored) { return; }
            } else record[i]=ok?1:-1;
            if(this==trip && TripService.get()!=null) TripService.get().reportSmsProgress();
        }
    }
    @Override public void onReceive(Context c,Intent intent) {
        ("trip".equals(intent.getStringExtra("channel"))?trip:direct).accept(intent,getResultCode()==Activity.RESULT_OK);
    }
}
