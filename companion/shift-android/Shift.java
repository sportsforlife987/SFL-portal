package in.sportsforlife.attendance.shift;

import android.Manifest;
import android.app.*;
import android.bluetooth.*;
import android.bluetooth.le.*;
import java.util.UUID;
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
  static final String PORTAL="https://sfl-portal.vercel.app";
  static final String LAPTOP="sfl-portal.vercel.app";
  static final String PREF="shift", TOKEN="token", CHANNEL="status";
  static final int BLUE=Color.rgb(35,75,180);
  static volatile boolean running;
  static volatile String status="";
  static final ExecutorService io=Executors.newSingleThreadExecutor();
  final Handler ui=new Handler(Looper.getMainLooper());
  EditText account, code;
  TextView info;
  Button action, forget, bluetooth;
  static volatile String radioState="Waiting for a shift";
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
    label(box,"SFL Shift 1.4  ·  "+LAPTOP,14,BLUE);
    label(box,"Pair only with your own SFL laptop. While enabled, this app checks for a working shift. It sends precise location to SFL during paired work, including while your phone is locked. Location pauses on breaks and after logout.",16,Color.DKGRAY);
    label(box,"Your manager sees battery level, connection status and distance status. Five confirmed minutes beyond 15 m count as time away and reduce productive time. Keep notifications on. You can pause or forget the pairing at any time.",15,Color.DKGRAY);
    label(box,"Optional Bluetooth helps your laptop check GPS errors. During checks, nearby devices can see a temporary SFL signal. Your name and pairing code are never broadcast.",15,Color.DKGRAY);
    bluetooth=new Button(this);box.addView(bluetooth);
    bluetooth.setOnClickListener(v->{
      if(prefs.getBoolean("ble",false))setBluetooth(false);
      else if(Build.VERSION.SDK_INT>=31)requestPermissions(new String[]{Manifest.permission.BLUETOOTH_ADVERTISE,Manifest.permission.BLUETOOTH_CONNECT},2);
      else setBluetooth(true);
    });
    info=label(box,"",17,BLUE);
    Button help=new Button(this);
    help.setText("How to pair with the website");
    help.setCompoundDrawablesWithIntrinsicBounds(android.R.drawable.ic_menu_help,0,0,0);
    help.setOnClickListener(v -> new AlertDialog.Builder(this)
      .setTitle("Connect your phone and laptop")
      .setMessage("1. On your laptop, sign in at "+LAPTOP+". Open your account menu and select Pair devices.\n\n"
        + "2. Review the location consent, tick the box if you agree and select Start pairing. Keep the page open.\n\n"
        + "3. On this phone, enter the username shown on the laptop and the one-time code shown on the laptop within 10 minutes. Tap Pair and enable automatic checks.\n\n"
        + "4. Allow precise location and notifications. Look for Phone paired on your laptop.\n\n"
        + "If the request expires, start again on the laptop.")
      .setPositiveButton("Got it",null).show());
    box.addView(help);
    account=new EditText(this); account.setHint("Portal email or username"); account.setSingleLine(true);
    account.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
    box.addView(account);
    code=new EditText(this); code.setHint("One-time code from laptop"); code.setSingleLine(true);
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
  void setBluetooth(boolean on){
    prefs.edit().putBoolean("ble",on).apply();
    radioState="Waiting for a shift";
    if(running)startService(new Intent(this,Monitor.class).setAction("radio"));
    refresh();
  }
  void refresh(){
    bluetooth.setText(prefs.getBoolean("ble",false)?"Bluetooth: "+radioState+" · Turn off":"Enable Bluetooth checks");
    boolean paired=prefs.contains(TOKEN);
    account.setVisibility(paired?View.GONE:View.VISIBLE);
    code.setVisibility(paired?View.GONE:View.VISIBLE);
    forget.setVisibility(paired?View.VISIBLE:View.GONE);
    action.setEnabled(!pending);
    action.setText(running?"Pause automatic checks":paired?"Resume automatic checks":"Pair and enable automatic checks");
    info.setText(status.isEmpty()?(paired?"Paused":"First choose Pair devices in your laptop account menu. Enter the one-time code here within 10 minutes."):status);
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
    if(request==2){
      boolean ok=grants.length==2 && grants[0]==0 && grants[1]==0;
      setBluetooth(ok);if(!ok)status="Bluetooth unavailable. Location alone is still available.";return;
    }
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
    if(!prefs.contains(TOKEN) && (value.length()<8 || value.length()>128)){code.setError("Enter the one-time code shown on your laptop");return;}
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
    HttpURLConnection c=(HttpURLConnection)new URL(PORTAL+"/api/phone-distance").openConnection();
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
    static final UUID SERVICE=UUID.fromString("72364338-951e-4c97-80bd-a4b086dc93a8");
    static final UUID PROOF=UUID.fromString("af778119-e748-4445-b6a4-734e2731e299");
    volatile BluetoothGattServer server;
    BluetoothLeAdvertiser advertiser;
    AdvertiseCallback callback;
    volatile byte[] proof;
    volatile boolean broadcasting;
    final Runnable expire=()->radioOff("Waiting for a fresh check");
    void radioOff(String reason){
      h.removeCallbacks(expire);
      proof=null;broadcasting=false;radioState=reason;
      try{if(advertiser!=null && callback!=null)advertiser.stopAdvertising(callback);}catch(Exception ignored){}
      try{if(server!=null)server.close();}catch(Exception ignored){}
      server=null;advertiser=null;callback=null;
    }
    void radio(String value){
      if(!getSharedPreferences(PREF,0).getBoolean("ble",false)||value.length()!=32){
        radioOff("Waiting for a shift");return;
      }
      try{
        BluetoothManager manager=getSystemService(BluetoothManager.class);
        BluetoothAdapter adapter=manager.getAdapter();
        if(adapter==null||!adapter.isEnabled()){radioOff("Turn on Bluetooth");return;}
        byte[] next=new byte[16];
        for(int k=0;k<16;k++)next[k]=(byte)Integer.parseInt(value.substring(k*2,k*2+2),16);
        proof=next;
        h.removeCallbacks(expire);h.postDelayed(expire,45000);
        if(server!=null)return;
        advertiser=adapter.getBluetoothLeAdvertiser();
        if(advertiser==null){radioOff("Broadcast unsupported");return;}
        final BluetoothGattServerCallback handler=new BluetoothGattServerCallback(){
          public void onServiceAdded(int result,BluetoothGattService service){
            h.post(()->{
              if(handlerRef!=this || server==null)return;
              if(result!=BluetoothGatt.GATT_SUCCESS){radioOff("Service unavailable");return;}
              callback=new AdvertiseCallback(){
                public void onStartSuccess(AdvertiseSettings settings){
                  if(callback==this){broadcasting=true;radioState="Ready";}
                }
                public void onStartFailure(int err){if(callback==this)radioOff("Broadcast failed");}
              };
              try{
                advertiser.startAdvertising(new AdvertiseSettings.Builder().setConnectable(true)
                  .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_BALANCED).build(),
                  new AdvertiseData.Builder().addServiceUuid(new ParcelUuid(SERVICE)).build(),callback);
              }catch(Exception e){radioOff("Permission unavailable");}
            });
          }
          public void onCharacteristicReadRequest(BluetoothDevice device,int request,int offset,BluetoothGattCharacteristic item){
            BluetoothGattServer s=server;byte[] bytes=proof;
            if(s==null||handlerRef!=this)return;
            boolean valid=offset==0 && PROOF.equals(item.getUuid()) && bytes!=null;
            try{s.sendResponse(device,request,valid?BluetoothGatt.GATT_SUCCESS:BluetoothGatt.GATT_FAILURE,0,valid?bytes:null);}
            catch(Exception ignored){}
          }
        };
        handlerRef=handler;
        server=manager.openGattServer(this,handler);
        BluetoothGattService service=new BluetoothGattService(SERVICE,BluetoothGattService.SERVICE_TYPE_PRIMARY);
        service.addCharacteristic(new BluetoothGattCharacteristic(PROOF,BluetoothGattCharacteristic.PROPERTY_READ,BluetoothGattCharacteristic.PERMISSION_READ));
        if(server==null||!server.addService(service))radioOff("Service unavailable");
      }catch(Exception e){radioOff("Check Bluetooth permissions");}
    }
    volatile BluetoothGattServerCallback handlerRef;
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
      if("radio".equals(i.getAction())){radioOff("Waiting for next check");if(!live)stopSelf();return START_NOT_STICKY;}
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
          else b.put("battery", ((BatteryManager)getSystemService(BATTERY_SERVICE)).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY))
              .put("bluetoothReady",broadcasting).put("at",fix.getTime()).put("location",new JSONObject().put("latitude",fix.getLatitude())
            .put("longitude",fix.getLongitude()).put("accuracy",fix.getAccuracy()));
          if(!live)return;
          JSONObject result=post(b);
          h.post(()->{
            if(!live)return;
            if(result.optBoolean("revoked")||result.optBoolean("stopped")){
              getSharedPreferences(PREF,0).edit().clear().apply();stopSelf();return;
            }
            if(fix!=null){later(result.optString("status","Waiting for laptop"),15000);return;}
            if(!result.optBoolean("active")){radioOff("Waiting for a shift");later("Waiting for working shift · location off",30000);return;}
            radio(result.optString("bluetoothProof",""));
            locate();
          });
        }catch(Exception e){h.post(()->{if(live){radioOff("Offline");later("Connection interrupted · location off",20000);}});}
      });
    }
    Location best;
    final Runnable finishFix=()->{
      if(!live||!waiting||best==null)return;
      waiting=false;locations.removeUpdates(this);h.removeCallbacks(this.timeout);send(best);
    };
    final Runnable timeout=()->{
      waiting=false;h.removeCallbacks(finishFix);locations.removeUpdates(this);later("No fresh location · check GPS",5000);
    };
    void locate(){
      waiting=true;best=null;show(broadcasting?"Sharing location · Bluetooth on":"Sharing shift location");
      h.postDelayed(timeout,16000);
      for(String provider:new String[]{"fused","gps","network"}){
        try{if(locations.isProviderEnabled(provider))locations.requestLocationUpdates(provider,1000L,0f,this,Looper.getMainLooper());}
        catch(Exception ignored){}
      }
    }
    public void onLocationChanged(Location fix){
      if(!live||!waiting||!fix.hasAccuracy()||Math.abs(System.currentTimeMillis()-fix.getTime())>10000)return;
      if(best==null)h.postDelayed(finishFix,3500);
      if(best==null||fix.getAccuracy()<best.getAccuracy())best=fix;
      if(best.getAccuracy()<=4)finishFix.run();
    }
    public void onStatusChanged(String p,int s,Bundle b){}
    public void onProviderEnabled(String p){}
    public void onProviderDisabled(String p){}
    public void onDestroy(){
      live=running=false;radioOff("Paused");h.removeCallbacksAndMessages(null);
      if(locations!=null)locations.removeUpdates(this);
      status="Automatic checks paused";stopForeground(STOP_FOREGROUND_REMOVE);super.onDestroy();
    }
  }
}
