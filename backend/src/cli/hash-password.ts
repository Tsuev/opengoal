import readline from 'node:readline';
import { hashPassword } from '../auth.js';

async function main() {
  const arg = process.argv[2];
  let password = arg;
  if (!password) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    password = await new Promise<string>((resolve) => {
      let value = '';
      process.stdout.write('Пароль: ');
      process.stdin.on('data', (chunk) => {
        const str = chunk.toString();
        if (str.includes('\n') || str.includes('\r')) {
          rl.close();
          process.stdout.write('\n');
          resolve(value);
        } else if (str.includes('\u0003')) {
          process.exit(1);
        } else {
          value += str;
        }
      });
    });
  }
  if (!password || password.length < 8) {
    process.stderr.write('Пароль должен быть не короче 8 символов\n');
    process.exit(1);
  }
  const hash = await hashPassword(password);
  process.stdout.write(`${hash}\n`);
}

main();
