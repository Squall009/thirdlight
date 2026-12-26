/** The small text files of a dedicated server's folder: how it is started, and the README whoever runs it reads first. */
import { SERVER_PLATFORMS } from '@thirdlight/protocol';
import type { GameNames } from './texts';

type ServerPlatform = (typeof SERVER_PLATFORMS)[number];

/** `start.sh`: runs from its own folder, wherever it is started from; its arguments are the program's. */
export function startShText(): string {
  return `#!/bin/sh
cd "$(dirname "$(readlink -f "$0")")" || exit 1
exec ./runtime/node program/server.mjs "$@"
`;
}

/** `start.bat`: its window stays open when the server could not go on, so the last lines can be read. */
export function startBatText(names: GameNames): string {
  return ['@echo off', `title ${names.display} server`, 'cd /d "%~dp0"', 'runtime\\node.exe program\\server.mjs %*', 'if errorlevel 1 pause', ''].join('\r\n');
}

/** A heading and the lines under it. */
const part = (head: string, ...lines: string[]): string[] => ['', head, '-'.repeat(head.length), ...lines];

export function serverReadmeText(platform: ServerPlatform, names: GameNames, revision: number, port: number): string {
  const windows = platform === 'windows-x64';
  const start = windows ? 'start.bat' : './start.sh';
  return `${[
    `${names.display}: a server for others to join (revision ${revision})`,
    '',
    'This program runs the game and nobody plays at it: players join it from their own copies of the game.',
    'Everything it needs is in this folder; nothing has to be installed.',
    ...part(
      'Starting and stopping',
      ...(windows
        ? ['Extract the WHOLE zip (right-click, "Extract All..."), then double-click start.bat. The first time, Windows', 'asks whether the program may be reached over the network: allow it.']
        : ['Unpack the archive (tar -xzf <the file>.tar.gz), then run ./start.sh in a terminal.']),
      'Type help in its window to see what you can do: who is here, send somebody away, save, start over.',
      'Type stop to end it. The game is saved first, also when the window is closed or the machine shuts down.',
    ),
    ...part(
      'Settings',
      'server.toml has the name, a password, how many can play, the port, the saves and the options of the game.',
      'It explains itself. The server reads it when it starts: after a change, stop it and start it again.',
      'Delete the file and the next start writes a new one with everything as the game has it.',
      `A second server from this folder takes a settings file of its own: ${start} other.toml`,
      'Give it another port and another save slot.',
    ),
    ...part(
      'Joining',
      'Players need the game exported together with this server: the same version, or it does not let them in.',
      'On the same network the game lists this server by itself, or players type this machine\'s address; the server',
      'writes it when it starts.',
      `Over the internet they type the address your network has there. Your router has to pass TCP port ${port} on`,
      'to this machine ("port forwarding"), and a firewall has to let it through.',
      'The password keeps strangers out. It crosses the network as it is typed: do not use one you use elsewhere.',
    ),
    ...part(
      'Playing in a browser',
      'The game also opens in a browser at this server\'s address and joins it. Browsers play only over a secure',
      'connection: put a certificate and its key into server.toml, or a web server that has one in front of this',
      'server, passing everything on, web sockets included.',
    ),
    ...part(
      'Saves',
      'The saves folder has the game as it was last kept: copy it to keep a copy, delete it to start afresh.',
      'For a new version of the game, extract the new server beside the old one and copy server.toml and saves over.',
    ),
    ...(windows
      ? part('Always on', 'Task Scheduler starts it with the machine: a task that runs start.bat "At startup", whether anybody is', 'signed in or not.')
      : part(
          'Always on',
          `As a systemd service, in /etc/systemd/system/${names.file}-server.service (with this folder in /opt and a user of`,
          'its own):',
          '',
          '  [Unit]',
          `  Description=${names.display} server`,
          '  After=network-online.target',
          '',
          '  [Service]',
          `  ExecStart=/opt/${names.file}-server/start.sh`,
          '  User=games',
          '  Restart=on-failure',
          '',
          '  [Install]',
          '  WantedBy=multi-user.target',
          '',
          `Then: systemctl enable --now ${names.file}-server. The log is in: journalctl -u ${names.file}-server`,
        )),
  ].join('\n')}\n`;
}
