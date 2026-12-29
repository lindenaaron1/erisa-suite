-- The monthly returns of the N-PORT reports that are read another way than the form asks (src/data/filed-readings.ts), as filed.
-- class_monthly_returns holds the return each month had; a report found here is always read from here.
CREATE TABLE nport_filed_returns (
  class_id text NOT NULL,
  accession text NOT NULL,
  month date NOT NULL,
  ret numeric NOT NULL,
  PRIMARY KEY (class_id, accession, month)
);
