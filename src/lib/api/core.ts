// The account itself and everything the backend does outside the library: settings, the
// app lock, backups, reports, updates, media keys, the mini player, Discord, profile,
// backgrounds and speed dial.
import { invoke } from "@tauri-apps/api/core";
import type {
  Account,
  Background,
  DesktopInfo,
  DiscordActivity,
  HardwareInfo,
  LockStatus,
  NowPlayingInfo,
  Pin,
  RemoteCode,
  RemoteStatus,
  ToolProgress,
  UiLabels,
  UpdateInfo,
} from "./types";

export const core = {
  authState: () => invoke<Account | null>("auth_state"),
  signUp: (name: string, password: string, keep: boolean, username: string | null = null) =>
    invoke<{ account: Account; recoveryKey: string; onlineError: string | null }>("sign_up", { name, username, password, keep }),
  signIn: (name: string, password: string, keep: boolean) => invoke<Account>("sign_in", { name, password, keep }),
  resetPassword: (name: string, recoveryKey: string, newPassword: string) =>
    invoke<{ account: Account; recoveryKey: string }>("reset_password", { name, recoveryKey, newPassword }),
  signOut: () => invoke<void>("sign_out"),

  settingsLoad: () => invoke<{ account: Record<string, unknown>; device: Record<string, unknown> }>("settings_load"),
  settingSet: (scope: "account" | "device", key: string, value: unknown) => invoke<void>("setting_set", { scope, key, value }),

  queueSave: (queue: unknown) => invoke<void>("queue_save", { queue }),
  queueLoad: () => invoke<unknown>("queue_load"),

  mediaTrack: (nowPlaying: NowPlayingInfo) => invoke<void>("media_track", { nowPlaying }),
  mediaState: (playing: boolean, positionMs: number, durationMs: number) =>
    invoke<void>("media_state", { playing, positionMs: Math.max(0, Math.round(positionMs)), durationMs: Math.max(0, Math.round(durationMs)) }),

  openExternal: (url: string) => invoke<void>("open_external", { url }),
  exitApp: () => invoke<void>("exit_app"),

  remoteStatus: () => invoke<RemoteStatus>("remote_status"),
  remoteSetOn: (on: boolean) => invoke<void>("remote_set_on", { on }),
  remoteCode: (address: string) => invoke<RemoteCode>("remote_code", { address }),
  remotePhoneRemove: (id: string) => invoke<void>("remote_phone_remove", { id }),
  remotePublish: (player: object, queue: object[] | null) => invoke<void>("remote_publish", { player, queue }),
  remoteTexts: (texts: Record<string, string>) => invoke<void>("remote_texts", { texts }),

  desktopInfo: () => invoke<DesktopInfo>("desktop_info"),
  mainWindowShow: () => invoke<void>("main_window_show"),
  miniToggle: () => invoke<void>("mini_toggle"),
  lyricsUnlock: (unlocked: boolean) => invoke<void>("lyrics_unlock", { unlocked }),
  lyricsActive: (active: boolean) => invoke<void>("lyrics_active", { active }),
  toolsPrepare: () => invoke<ToolProgress[]>("tools_prepare"),
  uiLabels: (labels: UiLabels) => invoke<void>("ui_labels", { labels }),
  hardwareInfo: () => invoke<HardwareInfo>("hardware_info"),
  discordPreview: () => invoke<DiscordActivity | null>("discord_preview"),
  updateCheck: () => invoke<UpdateInfo | null>("update_check"),
  updateInstall: () => invoke<void>("update_install"),
  updateReady: () => invoke<UpdateInfo | null>("update_ready"),

  recoveryKeySave: (text: string) => invoke<boolean>("recovery_key_save", { text }),
  accountChangePassword: (currentPassword: string, newPassword: string) => invoke<void>("account_change_password", { currentPassword, newPassword }),
  accountNewRecoveryKey: (password: string) => invoke<string>("account_new_recovery_key", { password }),
  libraryDamaged: () => invoke<string | null>("library_damaged"),
  libraryRestoreNewest: () => invoke<number>("library_restore_newest"),
  lockStatus: () => invoke<LockStatus>("lock_status"),
  lockSetPin: (password: string, pin: string) => invoke<void>("lock_set_pin", { password, pin }),
  lockOff: (password: string) => invoke<void>("lock_off", { password }),
  lockSetHello: (on: boolean) => invoke<void>("lock_set_hello", { on }),
  lockUnlockPin: (pin: string) => invoke<void>("lock_unlock_pin", { pin }),
  lockUnlockHello: (message: string) => invoke<boolean>("lock_unlock_hello", { message }),
  reportProblem: (message: string, picture: Uint8Array) => invoke<void>("report_problem", picture, { headers: { message: encodeURIComponent(message) } }),
  reportError: (what: string) => invoke<void>("report_error", { what }),
  backupCreate: () => invoke<boolean>("backup_create"),
  backupRestore: () => invoke<number>("backup_restore"),
  backupSuggestedFolder: () => invoke<string>("backup_suggested_folder"),
  backupFolderPick: () => invoke<string | null>("backup_folder_pick"),

  // Images go as raw bytes (no JSON encoding); the extra details travel in headers.
  profileImageSet: (kind: "avatar" | "banner", bytes: Uint8Array) => invoke<Account>("profile_image_set", bytes, { headers: { kind } }),
  profileImageClear: (kind: "avatar" | "banner") => invoke<Account>("profile_image_clear", { kind }),
  profileNameSet: (name: string) => invoke<Account>("profile_name_set", { name }),
  imageSave: (png: Uint8Array, name: string) => invoke<boolean>("image_save", png, { headers: { name: encodeURIComponent(name) } }),
  backgroundsList: () => invoke<Background[]>("backgrounds_list"),
  backgroundAdd: (bytes: Uint8Array) => invoke<Background>("background_add", bytes),
  backgroundLookSet: (id: string, look: object) => invoke<void>("background_look_set", { id, look }),
  backgroundDelete: (id: string) => invoke<void>("background_delete", { id }),
  speedDialList: () => invoke<Pin[]>("speed_dial_list"),
  speedDialSet: (pin: Pin, on: boolean) => invoke<void>("speed_dial_set", { pin, on }),
  speedDialOrder: (keys: string[]) => invoke<void>("speed_dial_order", { keys }),

  takeOpenLink: () => invoke<string | null>("take_open_link"),
  coverSave: (url: string, name: string) => invoke<boolean>("cover_save", { url, name }),
  coverDragPrepare: (url: string, name: string) => invoke<void>("cover_drag_prepare", { url, name }),
  coverDragStart: () => invoke<void>("cover_drag_start"),
  logTail: () => invoke<string>("log_tail"),
  releaseNotes: () => invoke<string>("release_notes"),
};
