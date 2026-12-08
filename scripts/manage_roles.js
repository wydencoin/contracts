// Uso com Hardhat (recomendado):
//   ACTION=check  CONTRACT=RedemptionManager ROLE=CONFIRMER_ROLE TARGET_ADDRESS=0x... npx hardhat run scripts/manage_roles.js --network besuLocal
//   ACTION=grant  CONTRACT=RedemptionManager ROLE=CONFIRMER_ROLE TARGET_ADDRESS=0x... npx hardhat run scripts/manage_roles.js --network besuLocal
//   ACTION=revoke CONTRACT=WydenCoin         ROLE=MINTER_ROLE    TARGET_ADDRESS=0x... npx hardhat run scripts/manage_roles.js --network besuLocal

const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

const VALID_ACTIONS = ["check", "grant", "revoke"];
const TX_GAS_LIMIT = 500000;

const CONTRACT_ROLES = {
  wydencoin: {
    canonicalName: "WydenCoin",
    roles: ["DEFAULT_ADMIN_ROLE", "MINTER_ROLE", "DIRECTOR_ROLE", "PAUSER_ROLE"]
  },
  redemptionmanager: {
    canonicalName: "RedemptionManager",
    roles: ["DEFAULT_ADMIN_ROLE", "CONFIRMER_ROLE", "MANAGER_ROLE"]
  }
};

function resolveRoleHash(roleName, ethersLib = hre.ethers) {
  return roleName === "DEFAULT_ADMIN_ROLE"
    ? ethersLib.ZeroHash
    : ethersLib.id(roleName);
}

function parseCliArgs(argv = []) {
  const parsed = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const value = argv[i + 1];
    if (value && !value.startsWith("--")) {
      parsed[key] = value;
      i++;
    }
  }
  return parsed;
}

function parseOptions(env = process.env, argv = process.argv.slice(2)) {
  const cli = parseCliArgs(argv);
  return {
    action: cli.action || env.ACTION || "",
    contractName: cli.contract || env.CONTRACT || "",
    roleName: cli.role || env.ROLE || "",
    targetAddress: cli.address || env.TARGET_ADDRESS || env.ADDRESS || "",
    addressesFile: cli["addresses-file"] || env.ADDRESSES_FILE || path.join(__dirname, "..", "addresses.json")
  };
}

function validateParams({ action, contractName, roleName, targetAddress }, ethersLib = hre.ethers) {
  const normalizedAction = String(action || "").trim().toLowerCase();
  if (!VALID_ACTIONS.includes(normalizedAction)) {
    throw new Error(`Acao invalida: '${action || ""}'. Use: ${VALID_ACTIONS.join(", ")}.`);
  }

  const normalizedContractKey = String(contractName || "").trim().toLowerCase();
  const meta = CONTRACT_ROLES[normalizedContractKey];
  if (!meta) {
    throw new Error(`Contrato invalido: '${contractName || ""}'. Use 'WydenCoin' ou 'RedemptionManager'.`);
  }

  const normalizedRole = String(roleName || "").trim().toUpperCase();
  if (!meta.roles.includes(normalizedRole)) {
    throw new Error(
      `Role invalida para ${meta.canonicalName}: '${roleName || ""}'. Roles permitidas: ${meta.roles.join(", ")}.`
    );
  }

  if (!ethersLib.isAddress(targetAddress)) {
    throw new Error(`Endereco de destino invalido: '${targetAddress || ""}'.`);
  }

  return {
    action: normalizedAction,
    contractName: meta.canonicalName,
    roleName: normalizedRole,
    roleHash: resolveRoleHash(normalizedRole, ethersLib),
    targetAddress
  };
}

function loadDeployedAddress(contractName, addressesFile, ethersLib = hre.ethers) {
  if (!fs.existsSync(addressesFile)) {
    throw new Error(
      `Arquivo de enderecos nao encontrado em '${addressesFile}'. Execute o deploy ou informe ADDRESSES_FILE.`
    );
  }

  const addresses = JSON.parse(fs.readFileSync(addressesFile, "utf-8"));
  const contractAddress = addresses[contractName];

  if (!contractAddress || !ethersLib.isAddress(contractAddress)) {
    throw new Error(`Endereco valido para '${contractName}' nao encontrado em '${addressesFile}'.`);
  }

  return contractAddress;
}

async function executeRoleAction({
  action,
  contract,
  contractName,
  roleName,
  roleHash,
  targetAddress,
  signer,
  ethersLib = hre.ethers
}) {
  if (action === "check") {
    const hasRole = Boolean(await contract.hasRole(roleHash, targetAddress));
    return {
      action,
      contractName,
      roleName,
      roleHash,
      targetAddress,
      hasRole
    };
  }

  const signerAddress = await signer.getAddress();
  const isAdmin = Boolean(await contract.hasRole(ethersLib.ZeroHash, signerAddress));
  if (!isAdmin) {
    throw new Error(
      `Signatario ${signerAddress} nao possui DEFAULT_ADMIN_ROLE no contrato ${contractName}.`
    );
  }

  const currentlyHasRole = Boolean(await contract.hasRole(roleHash, targetAddress));
  if (action === "grant" && currentlyHasRole) {
    return {
      action,
      contractName,
      roleName,
      roleHash,
      targetAddress,
      executedBy: signerAddress,
      changed: false
    };
  }
  if (action === "revoke" && !currentlyHasRole) {
    return {
      action,
      contractName,
      roleName,
      roleHash,
      targetAddress,
      executedBy: signerAddress,
      changed: false
    };
  }

  const contractWithSigner = contract.connect(signer);
  const tx = action === "grant"
    ? await contractWithSigner.grantRole(roleHash, targetAddress, { gasLimit: TX_GAS_LIMIT })
    : await contractWithSigner.revokeRole(roleHash, targetAddress, { gasLimit: TX_GAS_LIMIT });
  const receipt = await tx.wait();

  return {
    action,
    contractName,
    roleName,
    roleHash,
    targetAddress,
    executedBy: signerAddress,
    changed: true,
    txHash: receipt.hash,
    blockNumber: receipt.blockNumber
  };
}

async function main() {
  const options = parseOptions();
  const validated = validateParams(options);
  const contractAddress = loadDeployedAddress(validated.contractName, options.addressesFile);

  const [signer] = await hre.ethers.getSigners();
  const contract = await hre.ethers.getContractAt(validated.contractName, contractAddress, signer);

  const result = await executeRoleAction({
    ...validated,
    contract,
    signer
  });

  if (result.action === "check") {
    console.log(
      `[CHECK] ${result.contractName} (${contractAddress}) | ${result.roleName} | ${result.targetAddress} => ${result.hasRole}`
    );
    return result;
  }

  if (!result.changed) {
    const estado = result.action === "grant" ? "ja possui" : "ja nao possui";
    console.log(`[SKIP] ${result.targetAddress} ${estado} ${result.roleName} em ${result.contractName}.`);
    return result;
  }

  const verbo = result.action === "grant" ? "concedida a" : "revogada de";
  console.log(
    `[OK] ${result.roleName} ${verbo} ${result.targetAddress} em ${result.contractName} (tx: ${result.txHash}, bloco: ${result.blockNumber})`
  );
  return result;
}

module.exports = {
  CONTRACT_ROLES,
  VALID_ACTIONS,
  parseOptions,
  validateParams,
  loadDeployedAddress,
  executeRoleAction
};

if (require.main === module) {
  main().catch((err) => {
    console.error(`[ERRO] ${err.message}`);
    process.exit(1);
  });
}
