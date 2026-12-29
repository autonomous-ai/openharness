-- Members sign the climbing waiver once a year; the front desk checks this before a first session.
alter table members add column waiver_signed_at timestamptz;
