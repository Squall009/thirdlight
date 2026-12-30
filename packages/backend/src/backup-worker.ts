/** The thread one backup job runs on: it reads and writes gigabytes, and the backend answers the editor meanwhile. */
import { parentPort, workerData } from 'node:worker_threads';

import { guardCompression } from './ending-threads';
import { doBackupJob, type BackupJob } from './backup-jobs';

guardCompression();

parentPort!.postMessage(doBackupJob(workerData as BackupJob));
