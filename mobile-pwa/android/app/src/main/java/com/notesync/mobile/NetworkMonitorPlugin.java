package com.notesync.mobile;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "NetworkMonitor")
public class NetworkMonitorPlugin extends Plugin {

    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback networkCallback;
    private boolean lastConnected = false;
    private boolean lastValidated = false;
    private String lastType = "none";
    private boolean hasBaseline = false;

    @Override
    public void load() {
        super.load();
        Context context = getContext();
        if (context == null) return;
        connectivityManager = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
        if (connectivityManager == null) return;

        JSObject initial = buildStatus();
        lastConnected = initial.optBoolean("connected", false);
        lastValidated = initial.optBoolean("validated", false);
        lastType = initial.optString("connectionType", "none");
        hasBaseline = true;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) {
                    emitIfChanged();
                }

                @Override
                public void onCapabilitiesChanged(Network network, NetworkCapabilities capabilities) {
                    emitIfChanged();
                }

                @Override
                public void onLost(Network network) {
                    emitIfChanged();
                }
            };
            try {
                connectivityManager.registerDefaultNetworkCallback(networkCallback);
            } catch (Exception ignored) {
                networkCallback = null;
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (connectivityManager != null && networkCallback != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            try {
                connectivityManager.unregisterNetworkCallback(networkCallback);
            } catch (Exception ignored) {
            }
        }
        networkCallback = null;
        super.handleOnDestroy();
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(buildStatus());
    }

    private void emitIfChanged() {
        JSObject status = buildStatus();
        boolean connected = status.optBoolean("connected", false);
        boolean validated = status.optBoolean("validated", false);
        String type = status.optString("connectionType", "none");

        if (!hasBaseline || connected != lastConnected || validated != lastValidated || !type.equals(lastType)) {
            hasBaseline = true;
            lastConnected = connected;
            lastValidated = validated;
            lastType = type;
            notifyListeners("networkStatusChange", status);
        }
    }

    private JSObject buildStatus() {
        JSObject ret = new JSObject();
        boolean connected = false;
        boolean validated = false;
        String connectionType = "none";

        if (connectivityManager != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            Network active = connectivityManager.getActiveNetwork();
            if (active != null) {
                NetworkCapabilities caps = connectivityManager.getNetworkCapabilities(active);
                if (caps != null) {
                    connected = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
                    validated = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
                    if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                        connectionType = "wifi";
                    } else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) {
                        connectionType = "cellular";
                    } else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) {
                        connectionType = "ethernet";
                    } else if (connected) {
                        connectionType = "other";
                    }
                }
            }
        }

        ret.put("connected", connected);
        ret.put("validated", validated);
        ret.put("connectionType", connectionType);
        return ret;
    }
}
