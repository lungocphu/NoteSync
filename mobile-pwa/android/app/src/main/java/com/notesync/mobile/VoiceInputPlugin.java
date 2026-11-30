package com.notesync.mobile;

import android.app.Activity;
import android.content.Intent;
import android.speech.RecognizerIntent;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;

@CapacitorPlugin(name = "VoiceInput")
public class VoiceInputPlugin extends Plugin {

    @PluginMethod
    public void startDictation(PluginCall call) {
        String lang = call.getString("language", "vi-VN");
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(
            RecognizerIntent.EXTRA_LANGUAGE_MODEL,
            RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
        );
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
        intent.putExtra(RecognizerIntent.EXTRA_PROMPT, "Nói nội dung ghi chú...");

        try {
            startActivityForResult(call, intent, "handleSpeechResult");
        } catch (Exception e) {
            call.reject("Speech recognition unavailable on this device: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void handleSpeechResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            ArrayList<String> matches =
                result.getData().getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            String text = (matches != null && !matches.isEmpty()) ? matches.get(0) : "";
            JSObject ret = new JSObject();
            ret.put("text", text);
            call.resolve(ret);
        } else {
            JSObject ret = new JSObject();
            ret.put("text", "");
            ret.put("canceled", true);
            call.resolve(ret);
        }
    }
}
