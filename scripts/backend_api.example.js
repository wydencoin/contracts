require("dotenv").config();
const { ethers } = require("ethers");

// ==============================================================================
// 1. Configuracoes de Conexao e Variaveis (100% via .env / addresses.json)
// ==============================================================================

const RPC_URL = process.env.BESU_RPC_URL || "http://127.0.0.1:8545";
const ADMIN_PRIVATE_KEY = process.env.ADMIN_PRIVATE_KEY || process.env.DEPLOYER_PRIVATE_KEY || "";

let WYDENCOIN_ADDRESS = process.env.WYDENCOIN_ADDRESS || "";
let REDEMPTION_MANAGER_ADDRESS = process.env.REDEMPTION_MANAGER_ADDRESS || "";
try {
  const addrs = require("../addresses.json");
  if (!WYDENCOIN_ADDRESS && addrs.WydenCoin) WYDENCOIN_ADDRESS = addrs.WydenCoin;
  if (!REDEMPTION_MANAGER_ADDRESS && addrs.RedemptionManager) REDEMPTION_MANAGER_ADDRESS = addrs.RedemptionManager;
} catch (_) {}

const WYDENCOIN_ABI = [
  "function mintReward(address aluno, uint256 valor, bytes32 motivo) external",
  "function approve(address spender, uint256 value) returns (bool)",
  "function balanceOf(address account) view returns (uint256)",
  "function pause() external",
  "function unpause() external",
  "function paused() view returns (bool)"
];

const REDEMPTION_MANAGER_ABI = [
  "function resgatar(uint256 beneficioId, uint256 valor, uint64 expiraEm) external returns (uint256 id)",
  "function confirmarUso(uint256 id) external",
  "function cancelar(uint256 id) external",
  "function expirar(uint256 id) external",
  "event ResgateCriado(uint256 indexed id, address indexed aluno, uint256 beneficioId, uint256 valor, uint64 expiraEm)"
];

function criarClientes() {
  if (!ADMIN_PRIVATE_KEY || !WYDENCOIN_ADDRESS || !REDEMPTION_MANAGER_ADDRESS) {
    throw new Error(
      "Configure ADMIN_PRIVATE_KEY, WYDENCOIN_ADDRESS e REDEMPTION_MANAGER_ADDRESS no arquivo .env."
    );
  }
  const provider = new ethers.JsonRpcProvider(RPC_URL);
  const adminWallet = new ethers.Wallet(ADMIN_PRIVATE_KEY, provider);
  const wydenCoinAdmin = new ethers.Contract(WYDENCOIN_ADDRESS, WYDENCOIN_ABI, adminWallet);
  const redemptionManagerAdmin = new ethers.Contract(REDEMPTION_MANAGER_ADDRESS, REDEMPTION_MANAGER_ABI, adminWallet);
  return { provider, adminWallet, wydenCoinAdmin, redemptionManagerAdmin };
}

async function exemploLerSaldo(alunoAddress) {
  const { wydenCoinAdmin } = criarClientes();
  const saldo = await wydenCoinAdmin.balanceOf(alunoAddress);
  console.log(`Saldo do aluno: ${saldo.toString()} WC`);
}

async function exemploMintarMoedas(alunoAddress, valor, codigoMotivo = "SIA_15D") {
  const { wydenCoinAdmin } = criarClientes();
  const motivoBytes = ethers.encodeBytes32String(codigoMotivo);
  const tx = await wydenCoinAdmin.mintReward(alunoAddress, valor, motivoBytes);
  const receipt = await tx.wait();
  console.log(`Tokens emitidos no bloco ${receipt.blockNumber}. Hash: ${receipt.hash}`);
}

async function exemploResgatarBeneficio(alunoPrivateKey, beneficioId, valorWC, horasParaExpirar = 24) {
  const { provider } = criarClientes();
  const alunoWallet = new ethers.Wallet(alunoPrivateKey, provider);
  const rmAluno = new ethers.Contract(REDEMPTION_MANAGER_ADDRESS, REDEMPTION_MANAGER_ABI, alunoWallet);
  const expiraEm = Math.floor(Date.now() / 1000) + (horasParaExpirar * 3600);

  const tx = await rmAluno.resgatar(beneficioId, valorWC, expiraEm);
  const receipt = await tx.wait();

  for (const log of receipt.logs) {
    try {
      const parsedLog = rmAluno.interface.parseLog(log);
      if (parsedLog && parsedLog.name === "ResgateCriado") {
        console.log(`Resgate criado com ID on-chain: ${parsedLog.args[0].toString()}`);
      }
    } catch (_) {}
  }
}

async function exemploGerenciamentoVoucher(idBlockchain) {
  const { redemptionManagerAdmin } = criarClientes();
  await (await redemptionManagerAdmin.confirmarUso(idBlockchain)).wait();
  console.log("Uso confirmado e tokens queimados.");
}

module.exports = {
  criarClientes,
  exemploLerSaldo,
  exemploMintarMoedas,
  exemploResgatarBeneficio,
  exemploGerenciamentoVoucher
};
