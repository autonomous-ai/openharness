create table sessions (
  id bigserial primary key,
  gym text not null,
  kind text not null check (kind in ('open_climb', 'intro_class', 'youth_team', 'lead_course')),
  starts_at timestamptz not null,
  capacity integer not null check (capacity > 0)
);

create index sessions_gym_starts_at on sessions (gym, starts_at);
