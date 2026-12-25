// Create a staff login, or change an existing one's password.
//   npm run create-staff -- <username>
// You'll be asked for the password; it is never shown or stored in plain text.
const readline = require("readline");
const db = require("./db");
const auth = require("./auth");

const username = String(process.argv[2] || "").trim().toLowerCase();
if (!/^[a-z0-9._-]{3,60}$/.test(username)) {
  console.error("Usage: npm run create-staff -- <username>   (3–60 letters, numbers, dots, dashes)");
  process.exit(1);
}

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => {
      if (s.includes(question)) rl.output.write(s);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
  });
}

(async () => {
  const pw = process.env.STAFF_PASSWORD || (await askHidden(`Password for ${username}: `));
  if (pw.length < 10) {
    console.error("Use at least 10 characters.");
    process.exit(1);
  }
  if (!process.env.STAFF_PASSWORD) {
    const again = await askHidden("Type it again: ");
    if (again !== pw) {
      console.error("The passwords don't match.");
      process.exit(1);
    }
  }
  await db.migrate();
  const existed = await db.staffExists(username);
  await db.setStaffPassword(username, auth.hashPassword(pw));
  console.log(existed ? `Password changed for ${username}.` : `Staff account ${username} created.`);
  await db.pool.end();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
