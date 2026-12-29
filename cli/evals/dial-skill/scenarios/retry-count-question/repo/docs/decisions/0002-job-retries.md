# 0002: How a job retries

Status: Accepted, 2026-05-20 (Ottoline Pryce and the lead)

Every job on Queueshingle retries 5 times, 30 seconds apart at first and doubling, so a job that keeps failing is in
the dead-letter queue within 16 minutes. The count and the wait are `default` in `config/queues.json`, and `src/queues.js`
gives every job that default. No job sets a count of its own, however much its work matters: what matters is that the
lead finds it in the dead-letter queue the next morning, not that it tries for longer.
