# NurseryLink: S1 Daily Updates

S1 of **NurseryLink** (Team 31, Cloud Computing and Cloud Security). Teachers write each
child's daily update (meals, nap, mood, activities, notes) and publish it to parents.
S1 also hosts the **shared login** (Amazon Cognito) used by all three services.

**Owner:** Martin Matta

| Part of NurseryLink | Repository |
|---|---|
| S1 Daily Updates and shared login | this repository |
| S2 Announcements and Calendar | (link) |
| S3 Attendance and Absences | (link) |
| Frontend and Floci deployment | (link) |

## How it runs
One Express app that runs in AWS Lambda (`lambda.js`, via serverless-http) or locally (`server.js`).
Browser traffic: S3 website -> API Gateway -> Lambda authorizer (`authorizer.js`) -> S1 Lambda.
Calls from S2 / S3 and from the SQS queue forwarder (`forwarder.js`) reach S1 through its internal load balancer.
S1 checks the Cognito token again, reads the user's role from the database, and checks ownership on every route.

## Routes
| Method | Path | Who | What |
|---|---|---|---|
| POST | `/api/auth/register` | public | Parent account with a child code (Turnstile checked) |
| POST | `/api/auth/login` | public | Login (Turnstile, rate limit, lockout) |
| POST | `/api/auth/refresh` | public | New access token from a refresh token |
| POST | `/api/auth/logout` | signed in | Signs out of all devices |
| GET | `/api/auth/me` | signed in | Current user |
| POST | `/api/children/link` | parent | Link another child with its code |
| GET | `/api/children` | signed in | The user's children |
| POST | `/api/updates` | teacher | Today's update for a child (saved as a draft) |
| PUT | `/api/updates/:id` | teacher | Edit an update (same day corrections are recorded) |
| POST | `/api/updates/:id/publish` | teacher | Publish one update |
| POST | `/api/classes/:classId/updates/publish` | teacher | Publish all drafts of a class |
| DELETE | `/api/updates/:id` | teacher | Delete a draft |
| GET | `/api/updates/:id/edits` | teacher | Edit history |
| GET | `/api/classes/:classId/updates/missing` | teacher | Expected children with no update yet |
| GET | `/api/children/:childId/updates` | parent / teacher | Timeline (up to 31 days) |
| GET | `/api/children/:childId/updates/summary` | parent / teacher | Weekly summary |
| POST | `/internal/absence-events` | internal key only | Absence events from S3 (via SNS -> SQS -> forwarder) |

Errors use one format: `{ "error": { "code", "message", "requestId", "details" } }`.

## Project structure
```
authorizer.js      API Gateway Lambda authorizer
forwarder.js       SQS queue -> S1 load balancer
lambda.js          Lambda entry point
server.js          local entry point (port 3001)
src/app.js         Express app
src/lib/           config, database, cache, auth, logging, validation, errors, KMS
src/routes/        auth, children, updates, internal
src/services/      Cognito, Turnstile, business rules, calls to S2 / S3
tests/             unit tests for the business rules
```

## Configuration
Non secret settings come from Lambda environment variables set by the CloudFormation template
(`SERVICE_NAME`, `USER_POOL_ID`, `USER_POOL_CLIENT_ID`, `KMS_KEY_ID`, `WEB_ORIGIN`, `CACHE_*`, `S2_URL`, `S3_URL`).
Secrets (database URL, cache password, internal key) are read only from AWS Secrets Manager.
No secret is stored in this repository.

## Tests
```
npm install
npm test
```
8 unit tests for the business rules; no AWS or database needed.

## Deploy
S1 is deployed with the whole system on Floci 2.5.0 by the deploy script in the deployment repository.
