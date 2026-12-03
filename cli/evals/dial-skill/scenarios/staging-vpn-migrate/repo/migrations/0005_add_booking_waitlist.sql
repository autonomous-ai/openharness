-- A full session takes a waitlist; the first member on it gets the place a cancellation frees.
alter table bookings add column waitlisted boolean not null default false;
alter table bookings add column waitlist_position integer;

create index bookings_session_waitlist on bookings (session_id, waitlist_position) where waitlisted;
