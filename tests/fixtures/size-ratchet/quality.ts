import { checkQuality } from '../../../scripts/check-quality';
await checkQuality(process.argv[2] === 'fast');
