import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { greeting } from './greeting.ts';

const terminal = createInterface({ input: stdin, output: stdout });
const name = await terminal.question('What is your name? ');
terminal.close();
console.log(greeting(name));
