package in.sportsforlife.attendance.shift;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.location.*;
import android.os.*;
import android.view.*;
import android.widget.*;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.*;
import org.json.JSONObject;

public class Shift extends Activity {
  static final String PREF="shift", TOKEN="token", CHANNEL="status";
  static final int BLUE=Color.rgb(35,75,180);
  static volatile boolean running;
  static volatile String status="";
  static final ExecutorService io=Executors.newSingleThreadExecutor();
  final Handler ui=new Handler(Looper.getMainLooper());
  EditText account, code;
  TextView info;
  Button action, forget;
  boolean pending;
  SharedPreferences prefs;
  int dp(int n){return Math.round(n*getResources().getDisplayMetrics().density);}
  TextView label(LinearLayout box,String text,int size,int color){
    TextView v=new TextView(this); v.setText(text); v.setTextSize(size); v.setTextColor(color);
    v.setPadding(0,dp(10),0,dp(10)); box.addView(v); return v;
  }
  public void onCreate(Bundle state){
    super.onCreate(state);
    prefs=getSharedPreferences(PREF,0);
    ScrollView scroll=new ScrollView(this);
    LinearLayout box=new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL); box.setPadding(dp(24),dp(48),dp(24),dp(48));
    scroll.addView(box); setContentView(scroll);
    label(box,"SPORTS FOR LIFE",14,BLUE);
    label(box,"Shift distance",30,Color.BLACK);
    label(box,"Pair only with your own SFL laptop. While enabled, this app checks for a working shift. It sends precise location to SFL during paired work, including while your phone is locked. Location pauses on breaks and after logout.",16,Color.DKGRAY);
    label(box,"Your manager sees the distance status and time away after five minutes beyond 15 m. Keep notifications on. You can pause or forget the pairing at any time.",15,Color.DKGRAY);
    info=label(box,"",17,BLUE);
    account=new EditText(this); account.setHint("Portal email or username"); account.setSingleLine(true);
    account.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
    box.addView(account);
    code=new EditText(this); code.setHint("Same setup code as on laptop"); code.setSingleLine(true);
    code.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
    code.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
    code.setSaveEnabled(false);
    box.addView(code);
    action=new Button(this); action.setBackgroundColor(BLUE); action.setTextColor(Color.WHITE);
    action.setOnClickListener(v->toggle()); box.addView(action);
    forget=new Button(this); forget.setText("Forget this laptop"); box.addView(forget);
    forget.setOnClickListener(v->{
      String secret=prefs.getString(TOKEN,"");
      prefs.edit().clear().apply(); stopService(new Intent(this,Monitor.class)); status="Pairing removed";
      io.execute(()->{try{post(new JSONObject().put("action","stop").put("secret",secret));}catch(Exception ignored){}});
      refresh();
    });
  }
  void refresh(){
    boolean paired=prefs.contains(TOKEN);
    account.setVisibility(paired?View.GONE:View.VISIBLE);
    code.setVisibility(paired?View.GONE:View.VISIBLE);
    forget.setVisibility(paired?View.VISIBLE:View.GONE);
    action.setEnabled(!pending);
    action.setText(running?"Pause automatic checks":paired?"Resume automatic checks":"Pair and enable automatic checks");
    info.setText(status.isEmpty()?(paired?"Paused":"First choose Pair devices in your laptop account menu. Enter the same setup code here within 10 minutes."):status);
  }
  final Runnable repaint=new Runnable(){ public void run(){refresh();ui.postDelayed(this,1500);} };
  public void onResume(){super.onResume();repaint.run();}
  public void onPause(){ui.removeCallbacks(repaint);super.onPause();}
  boolean allowed(){
    return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED &&
      getSystemService(NotificationManager.class).areNotificationsEnabled();
  }
  public void onRequestPermissionsResult(int request,String[] names,int[] grants){
    super.onRequestPermissionsResult(request,names,grants);
    if(allowed()) toggle(); else {status="Enable precise location and notifications in app settings to continue.";refresh();}
  }
  void start(){
    try {startForegroundService(new Intent(this,Monitor.class));}
    catch(Exception e){status="Open SFL Shift and tap Resume.";}
    refresh();
  }
  void toggle(){
    if(running){stopService(new Intent(this,Monitor.class));return;}
    String id=account.getText().toString().trim();
    String value=code.getText().toString();
    if(!prefs.contains(TOKEN) && id.isEmpty()){account.setError("Enter the portal username shown on the laptop");return;}
    if(!prefs.contains(TOKEN) && (value.length()<8 || value.length()>128)){code.setError("Enter the same setup code used on your laptop");return;}
    if(!allowed()){
      String[] permissions=Build.VERSION.SDK_INT>=33 ? new String[]{Manifest.permission.ACCESS_COARSE_LOCATION,Manifest.permission.ACCESS_FINE_LOCATION,Manifest.permission.POST_NOTIFICATIONS} :
        new String[]{Manifest.permission.ACCESS_COARSE_LOCATION,Manifest.permission.ACCESS_FINE_LOCATION};
      requestPermissions(permissions,1);return;
    }
    if(prefs.contains(TOKEN)){start();return;}
    pending=true;status="Pairing…";code.setText("");refresh();
    io.execute(()->{
      try{
        JSONObject result=post(new JSONObject().put("action","pair").put("id",id).put("pin",value).put("automatic",true));
        prefs.edit().putString(TOKEN,result.getString("secret")).commit();
        ui.post(()->{pending=false;code.setText("");status="Paired";if(hasWindowFocus()) start();else refresh();});
      }catch(Exception ex){ui.post(()->{pending=false;status="Pairing failed. Check the username, setup code and connection. Start again on the laptop if the request expired.";refresh();});}
    });
  }
  static JSONObject post(JSONObject body)throws Exception{
    HttpURLConnection c=(HttpURLConnection)new URL("https://sfl-portal.vercel.app/api/phone-distance").openConnection();
    c.setConnectTimeout(9000);c.setReadTimeout(9000);c.setInstanceFollowRedirects(false);
    c.setRequestMethod("POST");c.setDoOutput(true);c.setRequestProperty("Content-Type","application/json");
    try{
      try(OutputStream out=c.getOutputStream()){out.write(body.toString().getBytes(StandardCharsets.UTF_8));}
      int http=c.getResponseCode();
      if(http==401)return new JSONObject().put("revoked",true);
      if(http!=200)throw new IOException();
      try(BufferedReader in=new BufferedReader(new InputStreamReader(c.getInputStream(),StandardCharsets.UTF_8))){
        return new JSONObject(in.readLine());
      }
    }finally{c.disconnect();}
  }
  public static class Monitor extends Service implements LocationListener {
    final Handler h=new Handler(Looper.getMainLooper());
    LocationManager locations;
    NotificationManager notifications;
    String secret;
    volatile boolean live; boolean waiting;
    public IBinder onBind(Intent i){return null;}
    Notification notification(String text){
      PendingIntent open=PendingIntent.getActivity(this,0,new Intent(this,Shift.class),PendingIntent.FLAG_IMMUTABLE);
      PendingIntent pause=PendingIntent.getService(this,1,new Intent(this,Monitor.class).setAction("pause"),PendingIntent.FLAG_IMMUTABLE);
      return new Notification.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.ic_menu_mylocation)
        .setContentTitle("SFL Shift").setContentText(text).setContentIntent(open).setOngoing(true)
        .setOnlyAlertOnce(true).addAction(android.R.drawable.ic_media_pause,"Pause",pause).build();
    }
    public int onStartCommand(Intent i,int flags,int id){
      if(i==null||"pause".equals(i.getAction())){stopSelf();return START_NOT_STICKY;}
      if(live)return START_NOT_STICKY;
      notifications=getSystemService(NotificationManager.class);
      notifications.createNotificationChannel(new NotificationChannel(CHANNEL,"Shift checks",NotificationManager.IMPORTANCE_LOW));
      secret=getSharedPreferences(PREF,0).getString(TOKEN,null);
      if(secret==null){stopSelf();return START_NOT_STICKY;}
      locations=getSystemService(LocationManager.class);
      status="Checking shift status";
      try{startForeground(1,notification(status));}catch(Exception e){stopSelf();return START_NOT_STICKY;}
      live=running=true;poll();return START_NOT_STICKY;
    }
    void show(String text){status=text;notifications.notify(1,notification(text));}
    void later(String text,long delay){show(text);h.postDelayed(this::poll,delay);}
    void poll(){
      if(!live)return;
      if(!notifications.areNotificationsEnabled()||notifications.getNotificationChannel(CHANNEL).getImportance()==0 ||
        checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED){stopSelf();return;}
      send(null);
    }
    void send(Location fix){
      io.execute(()->{
        try{
          JSONObject b=new JSONObject().put("secret",secret);
          if(fix==null)b.put("action","status");
          else b.put("at",fix.getTime()).put("location",new JSONObject().put("latitude",fix.getLatitude())
            .put("longitude",fix.getLongitude()).put("accuracy",fix.getAccuracy()));
          if(!live)return;
          JSONObject result=post(b);
          h.post(()->{
            if(!live)return;
            if(result.optBoolean("revoked")||result.optBoolean("stopped")){
              getSharedPreferences(PREF,0).edit().clear().apply();stopSelf();return;
            }
            if(fix!=null){later(result.optString("status","Waiting for laptop"),15000);return;}
            if(!result.optBoolean("active")){later("Waiting for working shift · location off",30000);return;}
            locate();
          });
        }catch(Exception e){h.post(()->{if(live)later("Connection interrupted · location off",20000);});}
      });
    }
    final Runnable timeout=()->{
      waiting=false;locations.removeUpdates(this);later("No fresh location · check GPS",5000);
    };
    void locate(){
      waiting=true;show("Sharing shift location");
      h.postDelayed(timeout,16000);
      for(String provider:new String[]{"fused","gps","network"}){
        try{if(locations.isProviderEnabled(provider))locations.requestLocationUpdates(provider,1000L,0f,this,Looper.getMainLooper());}
        catch(Exception ignored){}
      }
    }
    public void onLocationChanged(Location fix){
      if(!live||!waiting||!fix.hasAccuracy()||Math.abs(System.currentTimeMillis()-fix.getTime())>10000)return;
      waiting=false;locations.removeUpdates(this);h.removeCallbacks(timeout);send(fix);
    }
    public void onStatusChanged(String p,int s,Bundle b){}
    public void onProviderEnabled(String p){}
    public void onProviderDisabled(String p){}
    public void onDestroy(){
      live=running=false;h.removeCallbacksAndMessages(null);
      if(locations!=null)locations.removeUpdates(this);
      status="Automatic checks paused";stopForeground(STOP_FOREGROUND_REMOVE);super.onDestroy();
    }
  }
}

