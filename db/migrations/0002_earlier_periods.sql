-- The times a fund was in the plan before, when it left and came back. plan_funds holds the newest one.

CREATE TABLE plan_fund_periods (
  id bigserial,
  plan_fund_id bigint NOT NULL,
  from_date date,
  to_date date NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (plan_fund_id) REFERENCES plan_funds(id) ON DELETE CASCADE
);
CREATE INDEX plan_fund_periods_fund ON plan_fund_periods (plan_fund_id);
