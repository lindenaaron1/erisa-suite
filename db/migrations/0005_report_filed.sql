-- The day the shareholder report was filed that a name comes from: the newest report decides which index a fund shows.
ALTER TABLE index_names ADD COLUMN filed date;
