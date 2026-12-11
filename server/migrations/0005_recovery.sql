-- Password reset with the recovery code, from any PC: the hash of the code, and the sync
-- key wrapped (XOR) with a key derived from the code, so even a reset on a new PC can open
-- the synced library. The code is ~100 random bits, so a fast hash is enough.
ALTER TABLE users ADD COLUMN recovery_hash TEXT;
ALTER TABLE users ADD COLUMN recovery_wrap TEXT;
