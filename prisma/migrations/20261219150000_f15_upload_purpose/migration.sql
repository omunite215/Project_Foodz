-- F15: sharing pictures for Search and sharing (C §5.9). Alone: Postgres can't use a new enum
-- value in the transaction that adds it.
ALTER TYPE "UploadPurpose" ADD VALUE IF NOT EXISTS 'SITE_IMAGE';
