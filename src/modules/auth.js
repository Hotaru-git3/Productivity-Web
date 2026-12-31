import { 
  auth, 
  googleProvider, 
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  signOut as firebaseSignOut,
  onAuthStateChanged
} from "../firebase";
import { UI } from "./ui";

import { showToast } from "../utils/toast";

// Aturan verifikasi yang sudah ada: akun email dan password wajib
// terverifikasi sebelum dashboard dan datanya dimuat. Akun Google
// mengikuti aturan lama dan tidak digerbangi di sini.
function needsEmailVerification(user) {
  if (!user || user.emailVerified) return false;
  const providers = Array.isArray(user.providerData) ? user.providerData : [];
  if (providers.some((provider) => provider?.providerId === "google.com")) return false;
  return true;
}

export const AuthManager = {
  // Selama login atau daftar email berjalan, monitor tidak ikut campur:
  // alur itu sendiri yang mengirim verifikasi lalu signOut, supaya email
  // verifikasi tidak gagal karena sesi keburu ditutup monitor.
  _authFlowInProgress: false,
  // Google Login
  async loginWithGoogle() {
    try {
      const result = await signInWithPopup(auth, googleProvider);
      showToast(`Halo ${result.user.displayName}! Selamat datang.`, "success");
      return result.user;
    } catch (error) {
      console.error("Google login error:", error);
      if (error.code === 'auth/popup-blocked') {
        showToast("Popup diblokir browser! Izinkan popup untuk login.", "error");
      } else if (error.code === 'auth/unauthorized-domain') {
        showToast("Domain tidak diizinkan. Tambahkan localhost ke Firebase Auth settings!", "error");
      } else {
        showToast(error.message || "Gagal login, coba lagi.", "error");
      }
      throw error;
    }
  },

  // Email/Password Register
  async registerWithEmail(email, password) {
    this._authFlowInProgress = true;
    try {
      const result = await createUserWithEmailAndPassword(auth, email, password);
      await sendEmailVerification(result.user);
      // Dashboard tidak boleh sempat termuat sebelum email terverifikasi.
      await firebaseSignOut(auth);
      showToast("Akun berhasil dibuat! Verifikasi email dulu, lalu login.", "success");
      return null;
    } catch (error) {
      console.error("Register error:", error);
      if (error.code === 'auth/email-already-in-use') {
        showToast("Email sudah terdaftar!", "error");
      } else if (error.code === 'auth/weak-password') {
        showToast("Password terlalu lemah! Minimal 6 karakter.", "error");
      } else {
        showToast(error.message || "Gagal mendaftar!", "error");
      }
      throw error;
    } finally {
      this._authFlowInProgress = false;
    }
  },

  // Email/Password Login
  async loginWithEmail(email, password) {
  this._authFlowInProgress = true;
  try {
    const result = await signInWithEmailAndPassword(auth, email, password);
    
    if (!result.user.emailVerified) {
      await sendEmailVerification(result.user);
      showToast("Email belum diverifikasi! Cek inbox Anda.", "warning");
      await firebaseSignOut(auth);
      return null;
    }
    
    showToast(`Selamat datang kembali!`, "success");
    return result.user;
  } catch (error) {
    console.error("Login error:", error);
    
    // 🔥 HANDLE RATE LIMITING
    if (error.code === 'auth/too-many-requests') {
      showToast("Terlalu banyak percobaan! Tunggu beberapa menit atau coba login dengan Google.", "error");
    } else if (error.code === 'auth/user-not-found') {
      showToast("Email tidak ditemukan!", "error");
    } else if (error.code === 'auth/wrong-password') {
      showToast("Password salah!", "error");
    } else if (error.code === 'auth/invalid-email') {
      showToast("Format email tidak valid!", "error");
    } else {
      showToast(error.message || "Gagal login!", "error");
    }
    throw error;
  } finally {
    this._authFlowInProgress = false;
  }
},

  // Reset Password
async resetPassword(email) {
  try {
    await sendPasswordResetEmail(auth, email);
    // 🔥 TAMBAHKAN PESAN DENGAN PERINGATAN CEK SPAM
    showToast("Email reset password telah dikirim. Cek inbox atau folder Spam.", "success");
    return true;
  } catch (error) {
    console.error("Reset password error:", error);
    if (error.code === 'auth/user-not-found') {
      showToast("Email tidak ditemukan!", "error");
    } else if (error.code === 'auth/invalid-email') {
      showToast("Format email tidak valid!", "error");
    } else if (error.code === 'auth/too-many-requests') {
      showToast("Terlalu banyak permintaan! Coba lagi nanti.", "error");
    } else {
      showToast(error.message || "Gagal mengirim email reset password!", "error");
    }
    return false;
  }
},

  // Logout
  async logout({ silent = false } = {}) {
    try {
      await firebaseSignOut(auth);
      if (!silent) showToast("Berhasil logout. Sampai jumpa!", "success");
      return true;
    } catch (error) {
      console.error("Logout error:", error);
      showToast("Gagal logout!", "error");
      return false;
    }
  },

  // Monitor auth state
  monitorState() {
    onAuthStateChanged(auth, async (user) => {
      if (user && needsEmailVerification(user)) {
        // Belum terverifikasi: dashboard dan data tidak dimuat sama
        // sekali. Di luar alur login atau daftar, sesi langsung ditutup
        // supaya tidak menggantung sebagai sesi setengah masuk.
        UI.renderAuthState(null);
        if (!this._authFlowInProgress) {
          showToast("Email belum diverifikasi! Cek inbox Anda, lalu login lagi.", "warning");
          try {
            await firebaseSignOut(auth);
          } catch (error) {
            console.error("Sign out unverified error:", error);
          }
        }
        return;
      }
      UI.renderAuthState(user);
    });
  }
};