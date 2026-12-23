import { configVariable, defineConfig } from 'hardhat/config'
import hardhatToolboxViem from '@nomicfoundation/hardhat-toolbox-viem'

export default defineConfig({
  plugins: [hardhatToolboxViem],
  solidity: {
    version: '0.8.24',
    settings: {
      optimizer: {
        enabled: true,
        runs: 200
      },
      evmVersion: 'london'
    }
  },
  networks: {
    besuLocal: {
      type: 'http',
      url: configVariable('BESU_RPC_URL', { default: 'http://127.0.0.1:8545' }),
      accounts: [configVariable('DEPLOYER_PRIVATE_KEY')],
      gasPrice: 0,
      gas: 5000000
    }
  }
})
