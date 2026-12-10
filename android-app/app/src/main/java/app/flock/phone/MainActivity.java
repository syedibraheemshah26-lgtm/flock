package app.flock.phone;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/**
 * A window onto your own Flock server. Flock runs on your computer, so this app
 * needs one thing only: where that server lives. The address is saved, and the
 * window opens there next time.
 */
public class MainActivity extends Activity {

  private static final String PREFS = "flock";
  private static final String KEY = "server";

  private WebView web;
  private LinearLayout setup;
  private SharedPreferences prefs;
  private boolean showingWeb;

  @Override
  protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
    web = buildWeb();
    setup = buildSetup();
    // The phone app is its own app now: it signs into the cloud and shows your
    // synced chats. A desktop server is only an optional add-on for the full UI.
    boolean useDesktop = prefs.getBoolean("useDesktop", false);
    String server = prefs.getString(KEY, "");
    if (useDesktop && server != null && !server.isEmpty()) open(server);
    else openLocal();
  }

  // --- the window -------------------------------------------------------------

  @SuppressLint("SetJavaScriptEnabled")
  private WebView buildWeb() {
    WebView view = new WebView(this);
    view.setLayoutParams(new ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    WebSettings s = view.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setDatabaseEnabled(true);
    s.setUseWideViewPort(true);
    s.setLoadWithOverviewMode(true);
    s.setSupportZoom(false);
    s.setMediaPlaybackRequiresUserGesture(false);
    s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
    CookieManager.getInstance().setAcceptCookie(true);
    view.setWebChromeClient(new WebChromeClient());
    view.setBackgroundColor(Color.parseColor("#0b0d12"));
    view.setWebViewClient(new WebViewClient() {
      @Override
      public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
        if (req == null || !req.isForMainFrame()) return;
        String url = req.getUrl().toString();
        if (url.startsWith("file:")) return; // local assets; do not reset
        Toast.makeText(MainActivity.this, "Could not reach Flock at that address.", Toast.LENGTH_LONG).show();
        prefs.edit().remove(KEY).putBoolean("useDesktop", false).apply();
        openLocal();
      }
    });
    return view;
  }

  private LinearLayout buildSetup() {
    LinearLayout box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setBackgroundColor(Color.parseColor("#0b0d12"));
    box.setGravity(Gravity.CENTER);
    int pad = dp(26);
    box.setPadding(pad, pad, pad, pad);

    TextView title = new TextView(this);
    title.setText("Flock");
    title.setTextColor(Color.parseColor("#e8ecf4"));
    title.setTextSize(30);
    title.setGravity(Gravity.CENTER);
    box.addView(title);

    TextView lead = new TextView(this);
    lead.setText("Flock runs on your computer. Type its address to open it here.");
    lead.setTextColor(Color.parseColor("#9aa3b5"));
    lead.setTextSize(15);
    lead.setGravity(Gravity.CENTER);
    lead.setPadding(0, dp(6), 0, dp(18));
    box.addView(lead);

    EditText field = new EditText(this);
    field.setTag("addr");
    field.setHint("http://192.168.1.5:3000");
    field.setHintTextColor(Color.parseColor("#5c6675"));
    field.setTextColor(Color.parseColor("#e8ecf4"));
    field.setTextSize(16);
    field.setSingleLine(true);
    field.setInputType(InputType.TYPE_TEXT_VARIATION_URI);
    field.setImeOptions(EditorInfo.IME_ACTION_GO);
    box.addView(field);

    Button open = new Button(this);
    open.setText("Open Flock");
    open.setAllCaps(false);
    open.setOnClickListener(v -> {
      String url = field.getText().toString().trim();
      if (url.isEmpty()) {
        Toast.makeText(this, "Type the address first.", Toast.LENGTH_SHORT).show();
        return;
      }
      prefs.edit().putString(KEY, url).putBoolean("useDesktop", true).apply();
      open(url);
    });
    field.setOnEditorActionListener((v, action, ev) -> { open.performClick(); return true; });
    box.addView(open);

    TextView help = new TextView(this);
    help.setText("Find it in the Flock desktop app: settings, phone access. "
        + "If the app asks for a token, add it to the address like "
        + "http://192.168.1.5:3000/?token=abc");
    help.setTextColor(Color.parseColor("#5c6675"));
    help.setTextSize(12);
    help.setGravity(Gravity.CENTER);
    help.setPadding(0, dp(16), 0, 0);
    box.addView(help);

    return box;
  }

  private void showSetup(String prefill) {
    showingWeb = false;
    setContentView(setup);
    EditText field = setup.findViewWithTag("addr");
    if (field != null && prefill != null && !prefill.isEmpty()) field.setText(prefill);
  }

  private void open(String url) {
    showingWeb = true;
    setContentView(web);
    web.loadUrl(normalize(url));
  }

  private void openLocal() {
    showingWeb = true;
    setContentView(web);
    web.loadUrl("file:///android_asset/index.html");
  }

  @Override
  public boolean onCreateOptionsMenu(android.view.Menu menu) {
    menu.add(0, 1, 0, "Connect to a desktop server");
    menu.add(0, 2, 0, "Use the cloud app");
    return true;
  }

  @Override
  public boolean onOptionsItemSelected(android.view.MenuItem item) {
    if (item.getItemId() == 1) {
      showSetup(prefs.getString(KEY, ""));
      return true;
    }
    if (item.getItemId() == 2) {
      prefs.edit().putBoolean("useDesktop", false).apply();
      openLocal();
      return true;
    }
    return super.onOptionsItemSelected(item);
  }

  /** "192.168.1.5:3000" becomes "http://192.168.1.5:3000". */
  private static String normalize(String url) {
    String out = url.trim();
    if (!out.startsWith("http://") && !out.startsWith("https://")) out = "http://" + out;
    return out;
  }

  private int dp(int value) {
    return (int) (value * getResources().getDisplayMetrics().density);
  }

  // --- back -------------------------------------------------------------------

  @Override
  public void onBackPressed() {
    if (showingWeb && web.canGoBack()) {
      web.goBack();
      return;
    }
    if (!showingWeb) {
      finish();
      return;
    }
    new AlertDialog.Builder(this)
        .setTitle("Flock")
        .setItems(new String[] { "Connect to a desktop server", "Use the cloud app", "Close" }, (dialog, which) -> {
          if (which == 0) showSetup(prefs.getString(KEY, ""));
          else if (which == 1) { prefs.edit().putBoolean("useDesktop", false).apply(); openLocal(); }
          else finish();
        })
        .show();
  }
}
