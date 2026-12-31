import { db } from "../firebase";
import { collection, addDoc, getDocs, updateDoc, doc, query, where } from "firebase/firestore";
import { AppState, captureSession, isSessionCurrent } from "./state";
import { showToast, showDeadlineSummaryToast, buildDeadlineSummary } from "../utils/toast";
import { getNotificationSettings } from "../utils/appSettings";
import { todayKey, addDaysToKey, dateKeyFromValue, daysUntilDeadline } from "../utils/dateLocal";
import { UI } from "./ui";

const REMINDERS_COLLECTION = collection(db, "reminders");
const CUSTOM_REMINDERS_COLLECTION = collection(db, "custom_reminders");

function notificationSupported() {
  return typeof window !== "undefined" && "Notification" in window;
}

export const NotificationManager = {
  permissionState() {
    if (!notificationSupported()) return "unsupported";
    return Notification.permission;
  },

  async requestPermission() {
    return this.permissionState() === "granted";
  },

  // Hanya meminta izin bila statusnya masih default. Dipakai interaksi
  // pertama dan tombol di Pengaturan, tidak memaksa prompt berulang
  // sesudah ditolak.
  async requestPermissionWithInteraction() {
    if (!notificationSupported()) return false;
    if (Notification.permission === "granted") return true;
    if (Notification.permission === "denied") return false;
    try {
      const permission = await Notification.requestPermission();
      return permission === "granted";
    } catch (error) {
      console.error("Gagal meminta izin notifikasi:", error);
      return false;
    }
  },

  send(title, body, options = {}) {
    if (!notificationSupported()) return null;
    if (Notification.permission !== "granted") return null;
    const settings = getNotificationSettings();
    try {
      const { tabId, ...rest } = options;
      const notification = new Notification(title, {
        body,
        icon: options.icon || "https://www.svgrepo.com/show/475656/google-color.svg",
        tag: options.tag || "productivity",
        // Toggle suara menggerbangi bunyi dan vibrasi sejauh API browser
        // mengizinkan: mati berarti silent, nyala berarti vibrasi pendek.
        silent: !settings.sound,
        ...(settings.sound && typeof navigator !== "undefined" && "vibrate" in navigator
          ? { vibrate: [200] }
          : {}),
        ...rest,
        silent: !settings.sound
      });
      notification.onclick = () => {
        window.focus();
        if (tabId) UI.switchTab(tabId);
        notification.close();
      };
      setTimeout(() => notification.close(), 8000);
      return notification;
    } catch (error) {
      console.error("Gagal kirim notifikasi:", error);
      return null;
    }
  },

  // Kandidat disaring dari AppState dulu. Query penanda ke Firestore
  // hanya jalan bila memang ada kandidat pada putaran ini.
  async checkDeadlines() {
    const captured = captureSession();
    if (!captured.uid) return null;
    if (!getNotificationSettings().deadline) return null;

    const now = new Date();
    const today = todayKey(now);
    const currentHour = now.getHours();

    const candidates = [];
    for (const task of AppState.tasks) {
      if (task.done || !task.deadline) continue;
      // Tugas sementara menunggu ID asli, dicek lagi sesudah sinkron.
      if (String(task.id).startsWith("tugas-sementara-")) continue;
      const daysLeft = daysUntilDeadline(task.deadline, now);
      if (daysLeft == null) continue;
      let type = null;
      if (daysLeft === 1 && currentHour >= 9 && currentHour <= 20) type = "h-1";
      else if (daysLeft === 0 && currentHour >= 8 && currentHour <= 22) type = "h-0";
      else if (daysLeft < 0 && !task.overdueNotified) type = "overdue";
      if (type) candidates.push({ task, type, daysLeft });
    }
    if (!candidates.length) return null;

    const sentReminders = await this.getTodaySentReminders(captured.uid, today);
    if (!isSessionCurrent(captured)) return null;
    const due = candidates.filter(
      ({ task, type }) => !sentReminders.has(`${type}_${task.id}_${today}`)
    );
    if (!due.length) return null;

    const rank = { overdue: 0, "h-0": 1, "h-1": 2 };
    due.sort((a, b) => rank[a.type] - rank[b.type] || a.daysLeft - b.daysLeft);
    const items = due.map(({ task, type }) => ({ title: task.title, type }));

    showDeadlineSummaryToast(items, () => UI.switchTab("tasks"));
    if (document.visibilityState !== "visible") {
      const summary = buildDeadlineSummary(items);
      this.send(summary.title, summary.body, { tabId: "tasks", tag: "deadline_summary" });
    }

    await Promise.all(due.map(async ({ task, type }) => {
      if (type === "overdue") {
        task.overdueNotified = true;
        // Penanda yang sudah ada di dokumen tugas disimpan permanen,
        // jadi tugas terlewat tidak diingatkan lagi tiap hari. Penanda
        // harian di koleksi reminders tetap jadi cadangan hari yang sama
        // bila tulisan ini gagal.
        try {
          await updateDoc(doc(db, "tasks", task.id), { overdueNotified: true });
        } catch (error) {
          console.error("Gagal menyimpan penanda overdue:", error);
        }
      }
      return this.saveSentReminder(captured.uid, {
        taskId: task.id, type, date: today, timestamp: Date.now()
      });
    }));
    return items;
  },

  async getTodaySentReminders(userId, today) {
    const sentReminders = new Set();
    try {
      const q = query(REMINDERS_COLLECTION, where("userId", "==", userId), where("date", "==", today));
      const querySnapshot = await getDocs(q);
      querySnapshot.forEach(docSnap => {
        const data = docSnap.data();
        sentReminders.add(`${data.type}_${data.taskId}_${data.date}`);
      });
    } catch (error) {
      console.error("Gagal ambil sent reminders:", error);
    }
    return sentReminders;
  },

  async saveSentReminder(userId, reminderData) {
    try {
      await addDoc(REMINDERS_COLLECTION, { userId, ...reminderData });
    } catch (error) {
      console.error("Gagal save sent reminder:", error);
    }
  },

  async sendDailySummary() {
    const captured = captureSession();
    if (!captured.uid) return;
    if (!getNotificationSettings().dailySummary) return;

    const pendingTasks = AppState.tasks.filter(t => !t.done);
    const today = todayKey();
    const completedToday = AppState.tasks.filter(t =>
      t.done && t.completedAt && dateKeyFromValue(t.completedAt) === today
    );
    const upcomingDeadlines = AppState.tasks.filter(t => {
      if (!t.deadline || t.done) return false;
      const daysLeft = daysUntilDeadline(t.deadline);
      return daysLeft != null && daysLeft <= 3 && daysLeft >= 0;
    });

    let summary = `Ringkasan Hari Ini:\n\n`;
    summary += `Tersisa: ${pendingTasks.length} tugas belum selesai\n`;
    summary += `Selesai hari ini: ${completedToday.length} tugas\n`;
    if (upcomingDeadlines.length > 0) {
      summary += `\nDeadline mepet (3 hari atau kurang):\n`;
      upcomingDeadlines.forEach(t => {
        summary += `  - ${t.title} (${daysUntilDeadline(t.deadline)} hari lagi)\n`;
      });
    }
    summary += `\nTotal catatan: ${AppState.notes.length}\n`;
    summary += `Streak: ${this.getStreak()} hari aktif`;

    this.send("Ringkasan harian", summary, { tabId: "dashboard", tag: "daily_summary" });
  },

  getStreak() {
    let streak = 0;
    const today = todayKey();
    for (let i = 0; i < 365; i++) {
      const dateStr = addDaysToKey(today, -i);
      if (AppState.activityLog[dateStr] > 0) streak++;
      else if (i > 0) break;
    }
    return streak;
  },

  async setCustomReminder(title, message, datetime, taskId = null) {
    const captured = captureSession();
    if (!captured.uid) {
      showToast("Masuk dulu untuk membuat pengingat.", "error");
      return false;
    }
    try {
      await addDoc(CUSTOM_REMINDERS_COLLECTION, {
        userId: captured.uid,
        title,
        message: message || title,
        datetime: datetime.toISOString(),
        taskId,
        createdAt: new Date().toISOString(),
        triggered: false
      });
      if (isSessionCurrent(captured)) {
        showToast(`Pengingat "${title}" berhasil dibuat.`, "success");
      }
      return true;
    } catch (error) {
      console.error("Gagal save custom reminder:", error);
      if (isSessionCurrent(captured)) showToast("Gagal menyimpan pengingat.", "error");
      return false;
    }
  },

  async checkCustomReminders() {
    const captured = captureSession();
    if (!captured.uid) return;
    const now = new Date();
    try {
      const q = query(
        CUSTOM_REMINDERS_COLLECTION,
        where("userId", "==", captured.uid),
        where("triggered", "==", false)
      );
      const querySnapshot = await getDocs(q);
      if (!isSessionCurrent(captured)) return;

      for (const docSnap of querySnapshot.docs) {
        if (!isSessionCurrent(captured)) return;
        const reminder = { id: docSnap.id, ...docSnap.data() };
        if (new Date(reminder.datetime) > now) continue;

        // Pengingat untuk tugas yang sudah selesai atau terhapus tidak
        // bunyi, langsung ditandai terpicu. Bila tugas belum termuat,
        // putaran ini dilewati supaya tidak salah saring.
        if (reminder.taskId) {
          if (!AppState.dataLoaded) continue;
          const task = AppState.tasks.find(t => t.id === reminder.taskId);
          if (!task || task.done) {
            await updateDoc(doc(db, "custom_reminders", reminder.id), {
              triggered: true,
              triggeredAt: now.toISOString()
            });
            continue;
          }
        }

        if (document.visibilityState === "visible") {
          showToast(reminder.title, "info");
        } else {
          this.send(reminder.title, reminder.message, {
            tabId: reminder.taskId ? "tasks" : "dashboard",
            tag: `custom_${reminder.id}`
          });
        }
        await updateDoc(doc(db, "custom_reminders", reminder.id), {
          triggered: true,
          triggeredAt: now.toISOString()
        });
      }
    } catch (error) {
      console.error("Gagal cek custom reminders:", error);
    }
  },

  // Pemeriksaan awal hanya satu jalur sesudah login di main.js.
  init() {}
};
