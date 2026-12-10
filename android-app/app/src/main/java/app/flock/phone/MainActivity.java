package app.flock.phone;

import android.app.Activity;
import android.content.Context;
import android.content.res.AssetManager;
import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

public class MainActivity extends Activity {

  static {
    System.loadLibrary("native-lib");
    System.loadLibrary("node");
  }

  public static boolean _startedNodeAlready = false;

  private WebView web;

  @Override
  protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    web = new WebView(this);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setDatabaseEnabled(true);
    s.setUseWideViewPort(true);
    s.setLoadWithOverviewMode(true);
    s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
    web.setWebViewClient(new WebViewClient());
    setContentView(web);

    if (!_startedNodeAlready) {
      _startedNodeAlready = true;
      new Thread(() -> {
        String filesDir = getApplicationContext().getFilesDir().getAbsolutePath();
        String nodeDir = filesDir + "/nodejs-project";
        if (wasAPKUpdated()) {
          File ref = new File(nodeDir);
          if (ref.exists()) deleteFolderRecursively(ref);
          copyAssetFolder(getApplicationContext().getAssets(), "nodejs-project", nodeDir);
          saveLastUpdateTime();
        }
        startNodeWithArguments(new String[]{"node", nodeDir + "/main.js", filesDir});
      }).start();
    }

    // Wait for the local server, then show it.
    new Thread(() -> {
      for (int i = 0; i < 120; i++) {
        try {
          java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL("http://127.0.0.1:3000/").openConnection();
          c.setConnectTimeout(500);
          c.connect();
          int code = c.getResponseCode();
          c.disconnect();
          if (code >= 200) break;
        } catch (Exception e) {
          try { Thread.sleep(500); } catch (InterruptedException ignored) {}
        }
      }
      runOnUiThread(() -> web.loadUrl("http://127.0.0.1:3000/"));
    }).start();
  }

  private native int startNodeWithArguments(String[] args);

  private boolean wasAPKUpdated() {
    android.content.SharedPreferences prefs = getApplicationContext().getSharedPreferences("NODEJS_MOBILE_PREFS", Context.MODE_PRIVATE);
    long previous = prefs.getLong("NODEJS_MOBILE_APK_LastUpdateTime", 0);
    long last = 1;
    try {
      android.content.pm.PackageInfo pi = getApplicationContext().getPackageManager().getPackageInfo(getApplicationContext().getPackageName(), 0);
      last = pi.lastUpdateTime;
    } catch (android.content.pm.PackageManager.NameNotFoundException e) { e.printStackTrace(); }
    return last != previous;
  }

  private void saveLastUpdateTime() {
    long last = 1;
    try {
      android.content.pm.PackageInfo pi = getApplicationContext().getPackageManager().getPackageInfo(getApplicationContext().getPackageName(), 0);
      last = pi.lastUpdateTime;
    } catch (android.content.pm.PackageManager.NameNotFoundException e) { e.printStackTrace(); }
    android.content.SharedPreferences prefs = getApplicationContext().getSharedPreferences("NODEJS_MOBILE_PREFS", Context.MODE_PRIVATE);
    prefs.edit().putLong("NODEJS_MOBILE_APK_LastUpdateTime", last).commit();
  }

  private static boolean deleteFolderRecursively(File file) {
    try {
      boolean res = true;
      File[] children = file.listFiles();
      if (children != null) for (File child : children) {
        if (child.isDirectory()) res &= deleteFolderRecursively(child);
        else res &= child.delete();
      }
      res &= file.delete();
      return res;
    } catch (Exception e) { e.printStackTrace(); return false; }
  }

  private static boolean copyAssetFolder(AssetManager am, String from, String to) {
    try {
      String[] files = am.list(from);
      boolean res = true;
      if (files == null || files.length == 0) {
        res &= copyAsset(am, from, to);
      } else {
        new File(to).mkdirs();
        for (String f : files) res &= copyAssetFolder(am, from + "/" + f, to + "/" + f);
      }
      return res;
    } catch (Exception e) { e.printStackTrace(); return false; }
  }

  private static boolean copyAsset(AssetManager am, String from, String to) {
    InputStream in = null; OutputStream out = null;
    try {
      in = am.open(from);
      new File(to).createNewFile();
      out = new FileOutputStream(to);
      copyFile(in, out);
      in.close(); in = null;
      out.flush(); out.close(); out = null;
      return true;
    } catch (Exception e) { e.printStackTrace(); return false; }
  }

  private static void copyFile(InputStream in, OutputStream out) throws IOException {
    byte[] buffer = new byte[1024];
    int read;
    while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
  }
}