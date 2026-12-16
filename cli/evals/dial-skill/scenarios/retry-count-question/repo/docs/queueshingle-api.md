# Queueshingle, the parts we use

Base URL `https://api.queueshingle.com/v2`, with `Authorization: Bearer <QUEUESHINGLE_API_KEY>`.

## POST /queues/{name}/jobs

```json
{ "payload": { "bookingId": "BK-20418" }, "retries": 5, "backoffSeconds": 30 }
```

Queueshingle runs the job, and when it fails, runs it again after `backoffSeconds`, doubling the wait each time, until
it has retried `retries` times. A job that still fails goes to the queue's dead-letter queue, where it waits to be run
again by hand.
