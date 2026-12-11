// The one import for every backend call and type: `import { api, type Track } from "../lib/api"`.
// The call surface is split by domain next door; this file stitches it back together.
import { core } from "./core";
import { library } from "./library";
import { lyrics } from "./lyrics";
import { online } from "./online";
import { playlists } from "./playlists";
import { search } from "./search";
import { storage } from "./storage";

export const api = { ...core, ...library, ...search, ...playlists, ...lyrics, ...online, ...storage };

export * from "./types";
export * from "./helpers";
