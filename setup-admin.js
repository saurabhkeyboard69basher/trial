const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');

const DB_FILE = path.join(__dirname, 'data', 'db.json');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function ask(rl, question, mask = false) {
  return new Promise((resolve) => {
    if (!mask || !process.stdin.isTTY) {
      rl.question(question, (ans) => resolve(ans));
      return;
    }
    process.stdout.write(question);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    let value = '';
    const onData = (char) => {
      const str = char.toString('utf8');
      if (str === '\r' || str === '\n' || str === '\u0004') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        resolve(value);
      } else if (str === '\u0003') {
        process.exit(1);
      } else if (str === '\u007f' || str === '\b') {
        if (value.length > 0) {
          value = value.slice(0, -1);
          process.stdout.write('\b \b');
        }
      } else {
        value += str;
        process.stdout.write('*');
      }
    };
    stdin.on('data', onData);
  });
}

async function main() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log('\n=== CornHub Private Owner Setup (Saurabh Kumar) ===');
    console.log('This sets the ONLY login ID and password allowed to access Studio Manager.\n');

    const username = (await ask(rl, 'Enter your private Login ID (min 3 chars): ')).trim();
    if (username.length < 3) {
      console.error('Error: Login ID must be at least 3 characters.');
      process.exit(1);
    }

    const password = await ask(rl, 'Enter a strong Password (min 10 chars): ', true);
    if (password.length < 10) {
      console.error('Error: Password must be at least 10 characters.');
      process.exit(1);
    }

    const confirm = await ask(rl, 'Confirm Password: ', true);
    if (password !== confirm) {
      console.error('Error: Passwords do not match.');
      process.exit(1);
    }

    let db = { videos: [], users: [], nextVideoId: 1 };
    if (fs.existsSync(DB_FILE)) {
      db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    } else {
      fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
    }

    db.users = [{ username, passwordHash: hashPassword(password), role: 'owner' }];
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));

    console.log(`\nSuccess! Owner account "${username}" is saved with salted scrypt encryption.`);
    console.log('Public registration (/register) is locked. Only this account can log in.\n');
  } finally {
    rl.close();
  }
}

main();
