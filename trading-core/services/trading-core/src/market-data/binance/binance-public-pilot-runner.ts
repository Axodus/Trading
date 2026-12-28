import { assertBinanceDevRuntimeNetworkAdmission, binanceDevArtifactSinkOptions } from './BinanceDevRuntimeContract.js';
import { BinancePilotArtifactSink } from './BinancePilotArtifactSink.js';
import { BinancePublicMarketDataPilot } from './BinancePublicMarketDataPilot.js';
import { assertBinanceUsdMPublicNetworkContractReady } from './BinanceUsdMOfficialContract.js';

const args = process.argv.slice(2);
if (args[0] !== '--capture' || args[1] !== '--run-id' || args.length !== 3) {
  process.stderr.write('usage: binance-public-pilot-runner --capture --run-id <run-id>\n');
  process.exitCode = 64;
} else {
  const runId = args[2];
  const root = '/var/tmp/axodus-binance-public-md-pilot';
  if (Object.keys(process.env).some((key) => /(?:BINANCE|EXCHANGE|TRADING).*(?:KEY|SECRET|TOKEN)|(?:API|SECRET|TOKEN).*(?:KEY|BINANCE)/i.test(key))) {
    process.stderr.write('PILOT_ENVIRONMENT_CONTAINS_PROHIBITED_CREDENTIAL_VARIABLE_NAME\n');
    process.exitCode = 77;
  } else {
    try {
      assertBinanceUsdMPublicNetworkContractReady();
      assertBinanceDevRuntimeNetworkAdmission();
      const sink = await BinancePilotArtifactSink.create(binanceDevArtifactSinkOptions(root, runId));
      const pilot = new BinancePublicMarketDataPilot({ runId, sink, includeBookTicker: false });
      process.once('SIGINT', () => { void pilot.stop('SIGINT'); });
      process.once('SIGTERM', () => { void pilot.stop('SIGTERM'); });
      await pilot.start();
      const receipt = await pilot.waitForStop();
      process.stdout.write(`${JSON.stringify(receipt)}\n`);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : 'PILOT_RUNNER_FAILED'}\n`);
      process.exitCode = 1;
    }
  }
}
