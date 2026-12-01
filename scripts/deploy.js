// npx hardhat run scripts/deploy.js --network localhost
// npx hardhat run scripts/deploy.js --network besuLocal
const { ethers } = require("hardhat");
const fs = require("fs");
const path = require("path");

async function grantIfMissing(contract, role, target, label) {
  if (!(await contract.hasRole(role, target))) {
    const tx = await contract.grantRole(role, target, { gasLimit: 500000 });
    await tx.wait();
    console.log(`[OK] ${label} concedida a ${target}`);
  }
}

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Iniciando deploy com a conta:", deployer.address);

  // 1. Deploy do WydenCoin
  console.log("-> Fazendo deploy do WydenCoin...");
  const wc = await ethers.deployContract("WydenCoin", { gasLimit: 5000000 });
  await wc.waitForDeployment();
  const wcAddress = await wc.getAddress();
  console.log(`[+] WydenCoin (WC) publicado em: ${wcAddress}`);

  // 2. Deploy do RedemptionManager
  console.log("-> Fazendo deploy do RedemptionManager...");
  const rm = await ethers.deployContract("RedemptionManager", [wcAddress], { gasLimit: 5000000 });
  await rm.waitForDeployment();
  const rmAddress = await rm.getAddress();
  console.log(`[+] RedemptionManager publicado em: ${rmAddress}`);

  // 3. Vincular RedemptionManager no WydenCoin
  console.log("-> Autorizando RedemptionManager no WydenCoin...");
  const txLink = await wc.setRedemptionManager(rmAddress, { gasLimit: 500000 });
  await txLink.wait();
  console.log("[OK] RedemptionManager autorizado com sucesso.");

  // 4. Configurar roles do WydenCoin via variaveis de ambiente (padrao: deployer)
  await grantIfMissing(wc, await wc.MINTER_ROLE(), process.env.MINTER_ADDRESS || deployer.address, "MINTER_ROLE");
  await grantIfMissing(wc, await wc.DIRECTOR_ROLE(), process.env.DIRECTOR_ADDRESS || deployer.address, "DIRECTOR_ROLE");
  await grantIfMissing(wc, await wc.PAUSER_ROLE(), process.env.PAUSER_ADDRESS || deployer.address, "PAUSER_ROLE");

  // 5. Configurar roles do RedemptionManager via variaveis de ambiente (padrao: deployer)
  await grantIfMissing(rm, await rm.CONFIRMER_ROLE(), process.env.CONFIRMER_ADDRESS || deployer.address, "CONFIRMER_ROLE");
  await grantIfMissing(rm, await rm.MANAGER_ROLE(), process.env.MANAGER_ADDRESS || deployer.address, "MANAGER_ROLE");

  // 6. Exportar enderecos para addresses.json (ignorado pelo Git)
  const network = await ethers.provider.getNetwork();
  const deployedAddresses = {
    WydenCoin: wcAddress,
    RedemptionManager: rmAddress,
    network: network.name,
    chainId: network.chainId.toString(),
    updatedAt: new Date().toISOString()
  };

  const outputPath = path.join(__dirname, "..", "addresses.json");
  fs.writeFileSync(outputPath, JSON.stringify(deployedAddresses, null, 2));
  console.log(`[OK] Enderecos gravados em: ${outputPath}`);
  console.log("\nDeploy finalizado com sucesso!");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
