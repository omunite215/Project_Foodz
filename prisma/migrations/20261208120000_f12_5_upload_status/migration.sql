-- F12.5: a menu photo with a background waits here for "Crop to a circle" or "Remove". Its own
-- file, because a value added to an enum can't be used in the transaction that adds it.
ALTER TYPE "UploadStatus" ADD VALUE IF NOT EXISTS 'NOT_CUT_OUT';
