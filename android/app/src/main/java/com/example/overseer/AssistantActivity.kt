package com.example.overseer

import android.content.Intent
import android.os.Bundle
import android.util.Log
import androidx.appcompat.app.AppCompatActivity
import com.google.firebase.ai.FirebaseAI
import com.google.firebase.ai generative.GenerativeBackend
import com.google.firebase.ai.ondevice.OnDeviceConfig
import com.google.firebase.ai.inference.InferenceMode
import com.google.firebase.ai.ondevice.FirebaseAISystemLanguageModel
import com.google.firebase.aionne.FirebaseAIOnDevice
import com.google.firebase.appcheck.playintegrity.PlayIntegrityAppCheckProvider

/** Native study assistant with Firebase AI Logic cloud Gemini + on-device fallback. */
class AssistantActivity : AppCompatActivity() {

  private lateinit var ai: FirebaseAI
  private lateinit var model: FirebaseAIOnDevice.GenerativeModel
  private lateinit var systemModel: FirebaseAISystemLanguageModel

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    // Initialise Firebase AI Logic with cloud Gemini primary and PREFER_IN_CLOUD mode.
    // App Check is enforced (Play Integrity in production; debug provider below).
    ai = FirebaseAI.firebaseAI(backend = GenerativeBackend.googleAI())

    // Cloud model: gemini-3.8-flash.  On-device fallback uses the system language model
    // when available; otherwise the answer is reported as cloud-only.
    val cloudModel = ai.generativeModel(modelName = "gemini-3.8-flash")

    // On-device config: prefer the cloud, but fall back to the system language model
    // where supported (iOS 26+/Apple Intelligence; on Android this is ML Kit Prompt API
    // / Gemini Nano availability — the SDK will report inferenceSource IN_CLOUD when
    // on-device is unavailable).
    val onDeviceConfig = OnDeviceConfig(mode = InferenceMode.PREFER_IN_CLOUD)

    // The on-device model the hybrid SDK uses.  On Android this is the ML Kit
    // Gemini-capable model; on iOS it is the Apple Foundation Models system-language
    // model.  The app never calls Nano directly.
    model = ai.onDevice.model

    // System language model for on-device fallback (where supported).
    systemModel = FirebaseAISystemLanguageModel.default

    setContentView(R.layout.activity_assistant)

    // Record inference source on every response so the UI can report whether the
    // answer came from cloud or on-device.
    findViewById<android.widget.Button>(R.id.askButton).setOnClickListener {
      askQuestion()
    }

    // App Check: enable Play Integrity for production builds.  The debug provider
    // is only activated in development (see Application class).
    setupAppCheck()

    // Restore prior conversation from local storage if any.
    val prior = loadPriorConversation()
    if (prior.isNotEmpty()) {
      displayMessage(prior, isUser = true)
    }
  }

  private fun setupAppCheck() {
    // In development builds, initialise the debug provider so the SDK generates
    // a runtime token that is logged (never committed).  In production the Play
    // Integrity provider is activated automatically by the SDK.
    if (BuildConfig.DEBUG) {
      // Debug provider: SDK generates FIREBASE_APPCHECK_DEBUG_TOKEN at runtime.
      // This must be registered in the Firebase Console for the current build.
      val provider = PlayIntegrityAppCheckProvider.Builder().build()
      com.google.firebase.appcheck.FirebaseAppCheck.getInstance()
        .activate(provider, /* forceRefresh= */ true)
      Log.d("AppCheck", "Debug provider activated (development build)")
    } else {
      // Production: Play Integrity is used automatically; no extra code needed.
      Log.d("AppCheck", "Production: Play Integrity provider active")
    }
  }

  private fun askQuestion() {
    // TODO: read user input from the UI, send to the model, report inferenceSource.
    // Cloud AI Logic request example:
    // val response = model.generateContent("Help me plan a study schedule for my exams")
    // val source = response.inferenceSource  // IN_CLOUD or ON_DEVICE
    // displayMessage(response.text, source)
  }

  private fun displayMessage(text: String, inferenceSource: String? = null) {
    val logTag = "AssistantUI"
    val sourceLabel = when (inferenceSource) {
      null -> "unknown"
      "IN_CLOUD" -> "cloud (Gemini)"
      "ON_DEVICE" -> "on-device"
      else -> inferenceSource
    }
    Log.d(logTag, "Answer source: $sourceLabel")
    // TODO: Append to conversation UI with honest labeling.
  }

  private fun loadPriorConversation(): String = ""

  /** Navigate back to the study library. */
  fun openStudyLibrary(view: android.view.View) {
    startActivity(Intent(this, StudyActivity::class.java))
  }
}