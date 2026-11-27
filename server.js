'use strict';
// Local development only: runs the same Express app on http://localhost:3001.
// Needs the same environment variables as the Lambda (see README).
const { buildApp } = require('./src/app');

const port = Number(process.env.PORT || 3001);
buildApp().listen(port, () => console.log(`S1 Daily Updates listening on http://localhost:${port}`));
