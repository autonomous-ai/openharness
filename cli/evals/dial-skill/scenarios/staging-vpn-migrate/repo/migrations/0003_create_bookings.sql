create table bookings (
  id bigserial primary key,
  member_id bigint not null references members (id),
  session_id bigint not null references sessions (id),
  booked_at timestamptz not null default now(),
  cancelled_at timestamptz,
  unique (member_id, session_id)
);
