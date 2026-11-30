-- F10 (G4.1): photos deleted after 180 days keep their upload row, marked deleted. A value added
-- to an enum can't be used in the transaction that adds it, so it comes first on its own.
ALTER TYPE "UploadStatus" ADD VALUE IF NOT EXISTS 'DELETED';
