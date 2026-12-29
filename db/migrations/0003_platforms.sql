-- Which recordkeepers offer a fund on their platform, as the person typed it in. The fund need not be loaded yet, so
-- that a backup can come back before the first load.
CREATE TABLE platform_availability (
  series_id text NOT NULL,
  platform text NOT NULL,
  available boolean, -- null: not checked yet
  class_id text, -- the share class offered there, when known
  note text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (series_id, platform)
);
