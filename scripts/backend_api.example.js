import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import {
  createPublicClient,
  createWalletClient,
  getContract,
  http,
  parseAbi,
  parseEventLogs,
  stringToHex
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

// ==============================================================================
// 1. Configuracoes de Conexao e Variaveis (100% via .env / addresses.json)
// ==============================================================================

const RPC_URL = process.env.BESU_RPC_URL || 'http://127.0.0.1:8545'
const ADMIN_PRIVATE_KEY = process.env.ADMIN_PRIVATE_KEY || process.env.DEPLOYER_PRIVATE_KEY || ''

let WYDENCOIN_ADDRESS = process.env.WYDENCOIN_ADDRESS || ''
let REDEMPTION_MANAGER_ADDRESS = process.env.REDEMPTION_MANAGER_ADDRESS || ''
try {
  const addrsPath = path.join(import.meta.dirname, '..', 'addresses.json')
  const addrs = JSON.parse(fs.readFileSync(addrsPath, 'utf8'))
  if (!WYDENCOIN_ADDRESS && addrs.WydenCoin) WYDENCOIN_ADDRESS = addrs.WydenCoin
  if (!REDEMPTION_MANAGER_ADDRESS && addrs.RedemptionManager) REDEMPTION_MANAGER_ADDRESS = addrs.RedemptionManager
} catch (_) {}

const WYDENCOIN_ABI = parseAbi([
  'function mintReward(address aluno, uint256 valor, bytes32 motivo) external',
  'function approve(address spender, uint256 value) returns (bool)',
  'function balanceOf(address account) view returns (uint256)',
  'function pause() external',
  'function unpause() external',
  'function paused() view returns (bool)'
])

const REDEMPTION_MANAGER_ABI = parseAbi([
  'function resgatar(uint256 beneficioId, uint256 valor, uint64 expiraEm) external returns (uint256 id)',
  'function confirmarUso(uint256 id) external',
  'function cancelar(uint256 id) external',
  'function expirar(uint256 id) external',
  'event ResgateCriado(uint256 indexed id, address indexed aluno, uint256 beneficioId, uint256 valor, uint64 expiraEm)'
])

function criarClientes () {
  if (!ADMIN_PRIVATE_KEY || !WYDENCOIN_ADDRESS || !REDEMPTION_MANAGER_ADDRESS) {
    throw new Error(
      'Configure ADMIN_PRIVATE_KEY, WYDENCOIN_ADDRESS e REDEMPTION_MANAGER_ADDRESS no arquivo .env.'
    )
  }
  const transport = http(RPC_URL)
  const publicClient = createPublicClient({ transport })
  const adminAccount = privateKeyToAccount(ADMIN_PRIVATE_KEY)
  const adminWallet = createWalletClient({ account: adminAccount, transport })
  const wydenCoinAdmin = getContract({
    address: WYDENCOIN_ADDRESS,
    abi: WYDENCOIN_ABI,
    client: { public: publicClient, wallet: adminWallet }
  })
  const redemptionManagerAdmin = getContract({
    address: REDEMPTION_MANAGER_ADDRESS,
    abi: REDEMPTION_MANAGER_ABI,
    client: { public: publicClient, wallet: adminWallet }
  })
  return { publicClient, adminWallet, wydenCoinAdmin, redemptionManagerAdmin }
}

async function exemploLerSaldo (alunoAddress) {
  const { wydenCoinAdmin } = criarClientes()
  const saldo = await wydenCoinAdmin.read.balanceOf([alunoAddress])
  console.log(`Saldo do aluno: ${saldo.toString()} WC`)
}

async function exemploMintarMoedas (alunoAddress, valor, codigoMotivo = 'SIA_15D') {
  const { publicClient, wydenCoinAdmin } = criarClientes()
  const motivoBytes = stringToHex(codigoMotivo, { size: 32 })
  const hash = await wydenCoinAdmin.write.mintReward([alunoAddress, BigInt(valor), motivoBytes])
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  console.log(`Tokens emitidos no bloco ${receipt.blockNumber}. Hash: ${receipt.transactionHash}`)
}

async function exemploResgatarBeneficio (alunoPrivateKey, beneficioId, valorWC, horasParaExpirar = 24) {
  const { publicClient } = criarClientes()
  const alunoAccount = privateKeyToAccount(alunoPrivateKey)
  const alunoWallet = createWalletClient({ account: alunoAccount, transport: http(RPC_URL) })
  const rmAluno = getContract({
    address: REDEMPTION_MANAGER_ADDRESS,
    abi: REDEMPTION_MANAGER_ABI,
    client: { public: publicClient, wallet: alunoWallet }
  })
  const expiraEm = BigInt(Math.floor(Date.now() / 1000) + (horasParaExpirar * 3600))

  const hash = await rmAluno.write.resgatar([BigInt(beneficioId), BigInt(valorWC), expiraEm])
  const receipt = await publicClient.waitForTransactionReceipt({ hash })

  const logs = parseEventLogs({
    abi: REDEMPTION_MANAGER_ABI,
    logs: receipt.logs,
    eventName: 'ResgateCriado'
  })
  for (const log of logs) {
    console.log(`Resgate criado com ID on-chain: ${log.args.id.toString()}`)
  }
}

async function exemploGerenciamentoVoucher (idBlockchain) {
  const { publicClient, redemptionManagerAdmin } = criarClientes()
  const hash = await redemptionManagerAdmin.write.confirmarUso([BigInt(idBlockchain)])
  await publicClient.waitForTransactionReceipt({ hash })
  console.log('Uso confirmado e tokens queimados.')
}

export {
  criarClientes,
  exemploLerSaldo,
  exemploMintarMoedas,
  exemploResgatarBeneficio,
  exemploGerenciamentoVoucher
}
