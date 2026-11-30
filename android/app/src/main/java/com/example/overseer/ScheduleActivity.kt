package com.example.overseer

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import android.content.Intent
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import com.example.overseer.data.firestore.AuthenticatedFirestoreRepository
import com.example.overseer.data.firestore.CanonicalCodecs
import com.example.overseer.data.firestore.ScheduleEvent
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.google.firebase.FirebaseApp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ListenerRegistration
import android.widget.Button
import android.widget.ImageButton
import java.text.SimpleDateFormat
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.LocalDate
import java.time.LocalTime
import java.util.Calendar
import java.util.Locale
import java.util.UUID
import com.google.android.material.navigation.NavigationBarView

class ScheduleActivity : AppCompatActivity() {
    private var eventListener: ListenerRegistration? = null
    private var events = emptyList<ScheduleEvent>()
    private lateinit var scheduleDate: TextView
    private lateinit var selectedDayDescription: TextView
    private lateinit var noClassesMessage: TextView
    private lateinit var classesContainer: LinearLayout
    private val calendar = Calendar.getInstance()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        try {
            FirebaseApp.initializeApp(this)
        } catch (_: Exception) {
            openAuth()
            return
        }
        val auth = FirebaseAuth.getInstance()
        if (auth.currentUser == null) {
            openAuth()
            return
        }
        setContentView(R.layout.activity_schedule)

        val scheduleDate = findViewById<TextView>(R.id.scheduleDate)
        val firestoreEvents = findViewById<LinearLayout>(R.id.firestoreEvents)
        val noClassesMessage = findViewById<TextView>(R.id.noClassesMessage)
        val googleCalendarResults = findViewById<TextView>(R.id.googleCalendarResults)
        val googleCalendarButton = findViewById<Button>(R.id.refreshGoogleCalendar)
        var googleCalendarCursor: String? = null
        var googleCalendarRange: Map<String, String>? = null
        var restartCalendarFromBeginning = false
        val googleEvents = linkedMapOf<String, String>()
        val dateFormat = SimpleDateFormat("EEEE, MMMM d", Locale.getDefault())
        val calendar = Calendar.getInstance()

        fun updateDate() {
            scheduleDate.text = dateFormat.format(calendar.time).uppercase(Locale.getDefault())
            renderEvents(firestoreEvents, noClassesMessage, calendar)
        }

        findViewById<ImageButton>(R.id.previousDayButton).setOnClickListener {
            calendar.add(Calendar.DAY_OF_MONTH, -1)
            updateDate()
        }
        findViewById<ImageButton>(R.id.nextDayButton).setOnClickListener {
            calendar.add(Calendar.DAY_OF_MONTH, 1)
            updateDate()
        }

        val repository = AuthenticatedFirestoreRepository(FirebaseFirestore.getInstance())
        findViewById<Button>(R.id.manageGoogleCalendar).setOnClickListener {
            startActivity(Intent(this, SettingsActivity::class.java))
        }
        googleCalendarButton.setOnClickListener {
            googleCalendarResults.text = "Loading Google Calendar events…"
            if (googleCalendarRange == null) googleCalendarRange = mapOf(
                "timeMin" to java.time.Instant.now().minusSeconds(7 * 86_400).toString(),
                "timeMax" to java.time.Instant.now().plusSeconds(31 * 86_400).toString(),
            )
            val range = googleCalendarRange!!
            val cursorForRequest = if (restartCalendarFromBeginning) null else googleCalendarCursor
            val query = range.entries.joinToString("&") { "${java.net.URLEncoder.encode(it.key, "UTF-8")}=${java.net.URLEncoder.encode(it.value, "UTF-8")}" } + (cursorForRequest?.let { "&cursor=${java.net.URLEncoder.encode(it, "UTF-8")}" } ?: "")
            GoogleWorkerClient.async(this, "GET", GoogleWorkerClient.path("calendar", "/events?$query")) { result, error ->
                    val workerError = error as? GoogleWorkerClient.GoogleWorkerException
                    val page = result ?: workerError?.payload?.takeIf { it.containsKey("calendars") }
                    if (page == null) {
                        if (workerError?.code == "INVALID_PAGE_CURSOR") {
                            googleCalendarCursor = null
                            restartCalendarFromBeginning = true
                            googleCalendarButton.text = "Refresh from beginning"
                            googleCalendarResults.text = "This continuation expired or is invalid. Loaded events are preserved; refresh to restart."
                            return@async
                        }
                        googleCalendarResults.text = when {
                            workerError?.status == 401 -> "Overseer sign-in expired. Sign in again to load Google events."
                            workerError != null && GoogleWorkerClient.cursorRecovery(workerError) == GoogleWorkerClient.CursorRecovery.RESTART_FROM_BEGINNING -> {
                                googleCalendarCursor = null
                                restartCalendarFromBeginning = true
                                googleCalendarButton.text = "Refresh from beginning"
                                "${workerError.message} Loaded events are preserved; refresh from the beginning after reconnecting."
                            }
                            workerError != null -> workerError.message
                            else -> "Google events unavailable because of a network error. Retry when connected."
                        }
                        return@async
                    }
                    val calendars = page["calendars"] as? List<*> ?: emptyList<Any>()
                    val lines = calendars.flatMap { rawCalendar ->
                        val calendar = rawCalendar as? Map<*, *> ?: return@flatMap emptyList()
                        val calendarId = calendar["calendarId"] as? String ?: "calendar"
                        val name = calendar["calendarName"] as? String ?: "Google Calendar"
                        val events = calendar["events"] as? List<*> ?: emptyList<Any>()
                        events.mapNotNull { rawEvent ->
                            val event = rawEvent as? Map<*, *> ?: return@mapNotNull null
                            val title = event["summary"] as? String ?: "Untitled Google event"
                            val start = event["start"] as? Map<*, *>
                            val startValue = (start?.get("dateTime") as? String) ?: (start?.get("date") as? String) ?: "Time not provided"
                            val displayTime = runCatching {
                                java.time.ZonedDateTime.parse(startValue).format(DateTimeFormatter.ofPattern("MMM d, h:mm a z", Locale.getDefault()))
                            }.recoverCatching {
                                val local = java.time.LocalDateTime.parse(startValue)
                                val zone = java.time.ZoneId.of(start?.get("timeZone") as? String ?: java.time.ZoneId.systemDefault().id)
                                local.atZone(zone).format(DateTimeFormatter.ofPattern("MMM d, h:mm a z", Locale.getDefault()))
                            }.getOrDefault(startValue)
                            val eventId = event["id"] as? String ?: "$title:$startValue"
                            "$calendarId:$eventId" to "Google · $name\n$title · $displayTime"
                        }
                    }
                    lines.forEach { (id, line) -> googleEvents[id] = line }
                    val pagination = page["pagination"] as? Map<*, *>
                    val pageError = page["error"] as? Map<*, *>
                    val errorCode = (pageError?.get("code") as? String) ?: workerError?.code
                    val errorMessage = (pageError?.get("message") as? String) ?: workerError?.message
                    googleCalendarCursor = pagination?.get("nextCursor") as? String
                    if (errorCode == "INVALID_PAGE_CURSOR") {
                        googleCalendarCursor = null
                        restartCalendarFromBeginning = true
                        googleCalendarButton.text = "Refresh from beginning"
                    } else if (pageError?.get("retryable") == false && googleCalendarCursor != null) {
                        restartCalendarFromBeginning = false
                        googleCalendarButton.text = "Continue past failed page"
                    } else if (pageError?.get("retryable") == false || (workerError != null && GoogleWorkerClient.cursorRecovery(workerError) == GoogleWorkerClient.CursorRecovery.RESTART_FROM_BEGINNING)) {
                        googleCalendarCursor = null
                        restartCalendarFromBeginning = true
                        googleCalendarButton.text = "Refresh from beginning"
                    } else {
                        restartCalendarFromBeginning = false
                        googleCalendarButton.text = if (googleCalendarCursor == null) "Refresh Google events" else "Load more Google events"
                        if (googleCalendarCursor == null && workerError == null && pageError == null) googleCalendarRange = null
                    }
                    val listing = if (googleEvents.isEmpty()) "No Google events have loaded yet." else googleEvents.values.take(50).joinToString("\n\n")
                    googleCalendarResults.text = when {
                        errorCode == "INVALID_PAGE_CURSOR" -> "$listing\n\nThis continuation expired or is invalid. Loaded events are preserved; refresh to restart."
                        errorMessage != null && pageError?.get("retryable") == true -> "$listing\n\n$errorMessage"
                        errorMessage != null -> "$listing\n\n$errorMessage Refresh from the beginning after reconnecting or correcting the request."
                        googleCalendarCursor != null -> "$listing\n\nMore events are available. Tap Load more."
                        googleEvents.isEmpty() -> "No Google events found in this date range."
                        else -> listing
                    }
                }
        }
        eventListener = repository.observeCollection(
            "events",
            decoder = { id, data -> CanonicalCodecs.decodeScheduleEvent(id, data) },
            onValue = { rows ->
                @Suppress("UNCHECKED_CAST")
                events = rows as List<ScheduleEvent>
                updateDate()
            },
            onError = { cause ->
                noClassesMessage.text = cause.localizedMessage ?: "Unable to load schedule"
                noClassesMessage.visibility = View.VISIBLE
            },
        )

        val bottomNavigation = findViewById<BottomNavigationView>(R.id.bottomNavigation)
        bottomNavigation.selectedItemId = R.id.nav_schedule
        bottomNavigation.labelVisibilityMode =
            NavigationBarView.LABEL_VISIBILITY_LABELED
        bottomNavigation.post {
            android.util.Log.d(
                "ScheduleNav",
                "Height: ${bottomNavigation.height}, labels: ${bottomNavigation.labelVisibilityMode}, items: ${bottomNavigation.menu.size()}"
            )
        }
        bottomNavigation.setOnItemSelectedListener { item ->
            when (item.itemId) {
                R.id.nav_home -> {
                    startActivity(Intent(this, MainActivity::class.java))
                    finish()
                    true
                }

                R.id.nav_schedule -> {
                    true
                }

                R.id.nav_study -> {
                    startActivity(Intent(this, CoursesActivity::class.java))
                    finish()
                    true
                }

                R.id.nav_focus -> {
                    startActivity(Intent(this, FocusActivity::class.java))
                    finish()
                    true
                }

                R.id.nav_profile -> {
                    startActivity(Intent(this, SettingsActivity::class.java))
                    finish()
                    true
                }

                else -> {
                    false
                }
            }
        }
        updateDate()
    }

    private fun renderEvents(container: LinearLayout, empty: TextView, calendar: Calendar) {
        container.removeAllViews()

        val dayStart = Calendar.getInstance().apply {
            timeInMillis = calendar.timeInMillis
            set(Calendar.HOUR_OF_DAY, 0)
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
        }
        val dayEndMillis = dayStart.timeInMillis + 86_400_000L
        val dayEvents = events.filter { event ->
            val startMillis = event.startAt.seconds * 1000L + event.startAt.nanoseconds / 1_000_000L
            startMillis >= dayStart.timeInMillis && startMillis < dayEndMillis
        }.sortedBy { it.startAt.seconds }

        empty.visibility = if (dayEvents.isEmpty()) View.VISIBLE else View.GONE
        empty.text = "No events scheduled for this day."

        dayEvents.forEach { event ->
            val zone = runCatching { ZoneId.of(event.timeZoneId) }.getOrElse { ZoneId.systemDefault() }
            val start = Instant.ofEpochSecond(event.startAt.seconds, event.startAt.nanoseconds.toLong())
                .atZone(zone)
            val end = Instant.ofEpochSecond(event.endAt.seconds, event.endAt.nanoseconds.toLong())
                .atZone(zone)
            val timeFormatter = DateTimeFormatter.ofPattern("h:mm a", Locale.getDefault())
            val row = TextView(this)
            row.text = "${event.title}\n${timeFormatter.format(start)} – ${timeFormatter.format(end)}${if (event.location.isBlank()) "" else "\n${event.location}"}"
            row.setTextColor(getColor(R.color.overseer_navy))
            row.setPadding(24, 24, 24, 24)
            container.addView(row)
        }
    }

    override fun onDestroy() {
        eventListener?.remove()
        eventListener = null
        super.onDestroy()
    }

    private fun openAuth() {
        val intent = Intent(this, AuthActivity::class.java)
        intent.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK
        startActivity(intent)
        finish()
    }

    override fun onResume() { super.onResume(); if (::classesContainer.isInitialized) updateSchedule() }

    private fun currentDate() = calendar.time.toInstant().atZone(java.time.ZoneId.systemDefault()).toLocalDate()

    private fun updateSchedule() {
        val date = currentDate()
        scheduleDate.text = date.format(DateTimeFormatter.ofPattern("EEEE, MMMM d", java.util.Locale.getDefault())).uppercase(java.util.Locale.getDefault())
        selectedDayDescription.text = when (date) { LocalDate.now() -> "Your schedule for today."; LocalDate.now().plusDays(1) -> "Your schedule for tomorrow."; else -> "Your schedule for this day." }
        renderEvents(date)
    }

    private fun occurs(event: WorkspaceEvent, date: LocalDate): Boolean {
        val start = runCatching { LocalDate.parse(event.date) }.getOrNull() ?: return false
        return date == start || (event.repeatWeekly && date >= start && start.dayOfWeek == date.dayOfWeek)
    }

    private fun renderEvents(date: LocalDate) {
        classesContainer.removeAllViews()
        val data = WorkspaceRepository.load(this)
        val events = data.events.filter { occurs(it, date) }.sortedBy { it.startTime }
        noClassesMessage.visibility = if (events.isEmpty()) View.VISIBLE else View.GONE
        noClassesMessage.text = "No events scheduled for this day."
        events.forEach { event ->
            val cardContent = WorkspaceUi.column(this, 14)
            val top = WorkspaceUi.row(this)
            val copy = WorkspaceUi.column(this, 0)
            copy.addView(WorkspaceUi.text(this, event.title, 16f, WorkspaceUi.NAVY, true))
            copy.addView(WorkspaceUi.text(this, "${displayTime(event.startTime)} – ${displayTime(event.endTime)}", 13f, WorkspaceUi.MUTED).apply { setPadding(0, 4, 0, 0) })
            top.addView(copy, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            top.addView(WorkspaceUi.subtleButton(this, "Edit", R.drawable.ic_pencil) { showEventDialog(event) })
            cardContent.addView(top)
            val meta = listOfNotNull(event.type.replaceFirstChar { it.uppercase() }, event.location.takeIf(String::isNotBlank), data.courses.firstOrNull { it.id == event.courseId }?.name, if (event.repeatWeekly) "Repeats weekly" else null).joinToString(" · ")
            if (meta.isNotBlank()) cardContent.addView(WorkspaceUi.text(this, meta, 12f, WorkspaceUi.MUTED).apply { setPadding(0, 5, 0, 0) })
            if (event.description.isNotBlank()) cardContent.addView(WorkspaceUi.text(this, event.description, 13f).apply { setPadding(0, 5, 0, 0) })
            cardContent.addView(WorkspaceUi.subtleButton(this, "Delete event", R.drawable.ic_trash) { deleteEvent(event) })
            classesContainer.addView(WorkspaceUi.card(this, cardContent))
        }
    }

    private fun displayTime(value: String) = runCatching {
        val pattern = if (WorkspaceRepository.load(this).preferences.timeFormat == "24h") "HH:mm" else "h:mm a"
        LocalTime.parse(value).format(DateTimeFormatter.ofPattern(pattern))
    }.getOrDefault(value)

    private fun showEventDialog(existing: WorkspaceEvent?) {
        val data = WorkspaceRepository.load(this)
        var eventDate = runCatching { LocalDate.parse(existing?.date ?: currentDate().toString()) }.getOrDefault(currentDate())
        var startTime = existing?.startTime ?: "09:00"
        var endTime = existing?.endTime ?: "10:00"
        val form = WorkspaceUi.column(this, 4)
        fun input(hint: String, value: String, multi: Boolean = false) = WorkspaceUi.editText(this).apply { this.hint = hint; setText(value); if (multi) { minLines = 2; maxLines = 4; inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE }; form.addView(this) }
        val title = input("Event title", existing?.title.orEmpty())
        val description = input("Description", existing?.description.orEmpty(), true)
        val location = input("Location", existing?.location.orEmpty())
        val dateButton = WorkspaceUi.subtleButton(this, "Date · $eventDate") {}
        dateButton.setOnClickListener { DatePickerDialog(this, { _, y, m, day -> eventDate = LocalDate.of(y, m + 1, day); dateButton.text = "Date · $eventDate" }, eventDate.year, eventDate.monthValue - 1, eventDate.dayOfMonth).show() }
        form.addView(dateButton)
        val timeRow = WorkspaceUi.row(this)
        val startButton = WorkspaceUi.subtleButton(this, "Start · ${displayTime(startTime)}") {}
        val endButton = WorkspaceUi.subtleButton(this, "End · ${displayTime(endTime)}") {}
        startButton.setOnClickListener { chooseTime(startTime) { startTime = it; startButton.text = "Start · ${displayTime(it)}" } }
        endButton.setOnClickListener { chooseTime(endTime) { endTime = it; endButton.text = "End · ${displayTime(it)}" } }
        timeRow.addView(startButton, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)); timeRow.addView(endButton, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)); form.addView(timeRow)
        form.addView(WorkspaceUi.text(this, "Event type", 13f, WorkspaceUi.MUTED)); val types = listOf("class", "study", "personal", "other"); val type = WorkspaceUi.spinner(this, types, types.indexOf(existing?.type).coerceAtLeast(0)); form.addView(type)
        form.addView(WorkspaceUi.text(this, "Event color", 13f, WorkspaceUi.MUTED)); val colors = listOf("navy", "lime", "blue", "amber"); val color = WorkspaceUi.spinner(this, colors, colors.indexOf(existing?.color).coerceAtLeast(0)); form.addView(color)
        form.addView(WorkspaceUi.text(this, "Course", 13f, WorkspaceUi.MUTED)); val courseOptions = listOf("No course") + data.courses.map { it.name }; val course = WorkspaceUi.spinner(this, courseOptions, (data.courses.indexOfFirst { it.id == existing?.courseId } + 1).coerceAtLeast(0)); form.addView(course)
        val repeat = WorkspaceUi.checkBox(this).apply { text = "Repeat weekly"; isChecked = existing?.repeatWeekly ?: false }; form.addView(repeat)
        val scroll = android.widget.ScrollView(this).apply { addView(form) }
        val dialog = AlertDialog.Builder(this).setTitle(if (existing == null) "Add schedule event" else "Edit schedule event").setView(scroll).setNegativeButton("Cancel", null).setPositiveButton("Save", null).create()
        dialog.setOnShowListener { dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
            val clean = title.text.toString().trim(); val start = runCatching { LocalTime.parse(startTime) }.getOrNull(); val end = runCatching { LocalTime.parse(endTime) }.getOrNull()
            if (clean.isBlank()) { title.error = "Add a title"; return@setOnClickListener }
            if (start == null || end == null || end <= start) { Toast.makeText(this, "Choose a valid time range", Toast.LENGTH_SHORT).show(); return@setOnClickListener }
            val event = (existing ?: WorkspaceEvent(UUID.randomUUID().toString(), "", date = eventDate.toString(), startTime = startTime, endTime = endTime, createdAt = Instant.now().toString())).copy(
                title = clean, description = description.text.toString().trim(), date = eventDate.toString(), repeatWeekly = repeat.isChecked,
                startTime = startTime, endTime = endTime, type = types[type.selectedItemPosition], courseId = data.courses.getOrNull(course.selectedItemPosition - 1)?.id,
                location = location.text.toString().trim(), color = colors[color.selectedItemPosition],
            )
            val overlap = data.events.any { other -> other.id != event.id && occurs(other, eventDate) && other.startTime < event.endTime && event.startTime < other.endTime }
            val commit = { WorkspaceRepository.update(this) { current -> if (existing == null) current.copy(events = current.events + event) else current.copy(events = current.events.map { if (it.id == event.id) event else it }) }; dialog.dismiss(); updateSchedule() }
            if (overlap) AlertDialog.Builder(this).setTitle("Schedule conflict").setMessage("This event overlaps another event. Save it anyway?").setNegativeButton("Review", null).setPositiveButton("Save event") { _, _ -> commit() }.show() else commit()
        } }
        dialog.show()
    }

    private fun chooseTime(current: String, onPicked: (String) -> Unit) {
        val parsed = runCatching { LocalTime.parse(current) }.getOrDefault(LocalTime.of(9, 0))
        TimePickerDialog(this, { _, hour, minute -> onPicked(String.format(java.util.Locale.US, "%02d:%02d", hour, minute)) }, parsed.hour, parsed.minute, true).show()
    }

    private fun deleteEvent(event: WorkspaceEvent) {
        AlertDialog.Builder(this).setTitle("Delete event?").setMessage("${event.title} will be removed from your schedule.").setNegativeButton("Cancel", null).setPositiveButton("Delete") { _, _ ->
            WorkspaceRepository.update(this) { data -> data.copy(events = data.events.filterNot { it.id == event.id }) }; updateSchedule()
        }.show()
    }
}
