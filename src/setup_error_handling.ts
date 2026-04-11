import util from 'util';

process.on('unhandledRejection', (reason, promise) => {
    console.error('--- UNHANDLED REJECTION (setup) ---');
    console.error('Promise:', promise);
    console.error('Reason:', util.inspect(reason, { depth: null, colors: true }));
    console.error('---------------------------');
});

process.on('uncaughtException', (error) => {
    console.error('--- UNCAUGHT EXCEPTION (setup) ---');
    console.error(util.inspect(error, { depth: null, colors: true }));
    console.error('--------------------------');
});

console.log('Error handling setup complete.');
