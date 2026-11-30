# Overseer

**Your personal productivity workspace, powered by hybrid AI.**

Overseer is a hybrid AI-powered study and productivity workspace with responsive Web and native Android applications. It brings tasks, schedules, learning materials, and intelligent assistance into one organized environment.

Built with a privacy-first approach, Overseer combines on-device AI with cloud intelligence, giving users control over how and where their AI requests are processed.

**Live Web App:** https://overseer-hybrid-ai.netlify.app/

## Features

### Productivity
- Home dashboard with tasks, upcoming schedules, daily planning, and progress summaries
- Course library with lessons, completion tracking, and imported study materials
- Tasks with priorities, due dates, and course associations
- Dated and weekly recurring schedule events
- Day planner blocks linked to tasks and courses
- Focus sessions with short breaks, long breaks, recovery, history, and associations
- Progress summaries, profile settings, notifications, and keyboard-accessible Web navigation

### Hybrid AI
- AI assistant integrated into the productivity workspace
- Automatic, Local Only, and Cloud Only AI operating modes
- On-device AI support for compatible browser environments
- Cloud AI through Firebase AI Logic
- AI provider detection and availability handling
- Persistent assistant conversation history
- Account-specific AI privacy settings
- User-controlled cloud sharing preferences

### Google Integrations
- Gmail integration for connected email context
- Google Calendar integration for schedule context
- Google Classroom integration for learning-related context
- Google OAuth 2.0 authorization
- Integration status, reauthorization, and disconnect controls

### Cross-Platform Experience
- Responsive Web application with sidebar navigation
- Native Android application built with Kotlin and Jetpack Compose
- Shared visual identity across platforms
- Versioned JSON workspace backups for data transfer

## Privacy & AI

Overseer is designed to give users control over their AI experience.

Users can choose how AI requests are processed:

| Mode | Description |
|---|---|
| Local Only | Uses supported on-device AI capabilities |
| Cloud Only | Uses cloud AI capabilities |
| Automatic | Selects an available AI processing path based on supported capabilities and privacy settings |

On-device AI availability depends on the device, browser, and supported runtime.

Google integrations require user authorization. Connected services are used to retrieve supported information for the workspace and AI assistant.

Overseer aims to keep users in control of their data, connected accounts, and AI experience.

## Tech Stack

### Web
- React
- TypeScript
- Vite
- Tailwind CSS
- Firebase

### Android
- Kotlin
- Jetpack Compose

### AI & Backend
- Firebase AI Logic
- On-device AI
- Google Gemini
- Google OAuth 2.0
- Cloudflare Workers

## Local Development

### Web

```bash
cd web
npm install
npm run dev
```

Build the Web application:

```bash
npm run build
```

### Android

```bash
cd android
./gradlew assembleDebug testDebugUnitTest
```

Android builds require a configured JDK and Android SDK.

## Data Transfer

Overseer supports versioned JSON workspace backups between Web and Android.

### Export

- Android: **Settings → Export workspace JSON**
- Web: **Settings → Export application data**

Import the exported JSON on the other platform and confirm the merge.

Imports add records instead of replacing the destination workspace. Existing records are retained, identical IDs and records are deduplicated, and conflicting IDs are preserved as separate records.

Device-specific preferences and active timer state remain local.

The backup includes supported workspace records such as courses, lessons, materials, tasks, events, planner blocks, focus sessions, preferences, and timer state in a versioned JSON envelope.

Legacy Web exports and Android SharedPreferences are migrated on load.

Reset is a separate, explicitly confirmed action.

## Project

Overseer is being developed as a cross-platform productivity workspace that combines intelligent assistance with user-controlled privacy and organization.

**Live Web App:** https://overseer-hybrid-ai.netlify.app/
