// Relay Online: the account friends add, the server, activity, friends, shares, taste,
// the encrypted library sync and the listen-together room.
import { invoke } from "@tauri-apps/api/core";
import type { OnlineCollab, OnlineFriends, OnlineServer, OnlineShare, OnlineStatus, OnlineTaste } from "./types";

export const online = {
  onlineAvailable: () => invoke<boolean>("online_available"),
  onlineServer: () => invoke<OnlineServer>("online_server"),
  onlineServerSet: (url: string | null) => invoke<void>("online_server_set", { url }),
  onlineStatus: () => invoke<OnlineStatus>("online_status"),
  onlineUsernameFree: (username: string) => invoke<boolean>("online_username_free", { username }),
  onlineFinish: (password: string) => invoke<string>("online_finish", { password }),
  onlineSignOut: () => invoke<void>("online_sign_out"),
  onlineDelete: (password: string) => invoke<void>("online_delete", { password }),
  onlineActivityOn: () => invoke<boolean>("online_activity_on"),
  onlineSetActivity: (on: boolean) => invoke<void>("online_set_activity", { on }),
  onlineFriends: () => invoke<OnlineFriends>("online_friends"),
  onlineFriend: (action: "add" | "accept" | "remove", username: string) => invoke<void>("online_friend", { action, username }),
  onlineSetSync: (on: boolean) => invoke<void>("online_set_sync", { on }),
  onlineSyncNow: () => invoke<number>("online_sync_now"),
  onlineShareSend: (username: string, track: unknown) => invoke<void>("online_share_send", { username, track }),
  onlineShares: () => invoke<{ shares: OnlineShare[] }>("online_shares"),
  onlineSharesClear: () => invoke<void>("online_shares_clear"),
  onlineTaste: (username?: string) => invoke<OnlineTaste>("online_taste", { username: username ?? null }),
  onlineCollabShare: (playlistId: string, username: string) => invoke<void>("online_collab_share", { playlistId, username }),
  onlineCollabSync: () => invoke<OnlineCollab[]>("online_collab_sync"),
  onlineCollabLeave: (serverId: number) => invoke<void>("online_collab_leave", { serverId }),
  onlineEventsSocket: () => invoke<string>("online_events_socket"),
  onlineRoomCreate: () => invoke<string>("online_room_create"),
  onlineRoomSocket: (code: string) => invoke<string>("online_room_socket", { code }),
  onlineRoomSet: (code: string | null) => invoke<void>("online_room_set", { code }),
};
