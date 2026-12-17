// npx hardhat run scripts/deploy.js --network localhost
// npx hardhat run scripts/deploy.js --network besuLocal
import hre from 'hardhat'
import fs from 'node:fs'
import path from 'node:path'

async function grantIfMissing (contract, publicClient, role, target, label) {
  if (!(await contract.read.hasRole([role, target]))) {
    const hash = await contract.write.grantRole([role, target], { gas: 500000n })
    await publicClient.waitForTransactionReceipt({ hash })
    console.log(`[OK] ${label} concedida a ${target}`)
  }
}

async function main () {
  const { viem, networkName } = await hre.network.getOrCreate()
  const publicClient = await viem.getPublicClient()
  const [deployer] = await viem.getWalletClients()
  const deployerAddress = deployer.account.address

  console.log('Iniciando deploy com a conta:', deployerAddress)

  // 1. Deploy do WydenCoin
  console.log('-> Fazendo deploy do WydenCoin...')
  const wc = await viem.deployContract('WydenCoin', [], { gas: 5000000n })
  console.log(`[+] WydenCoin (WC) publicado em: ${wc.address}`)

  // 2. Deploy do RedemptionManager
  console.log('-> Fazendo deploy do RedemptionManager...')
  const rm = await viem.deployContract('RedemptionManager', [wc.address], { gas: 5000000n })
  console.log(`[+] RedemptionManager publicado em: ${rm.address}`)

  // 3. Vincular RedemptionManager no WydenCoin
  console.log('-> Autorizando RedemptionManager no WydenCoin...')
  const txLink = await wc.write.setRedemptionManager([rm.address], { gas: 500000n })
  await publicClient.waitForTransactionReceipt({ hash: txLink })
  console.log('[OK] RedemptionManager autorizado com sucesso.')

  // 4. Configurar roles do WydenCoin via variaveis de ambiente (padrao: deployer)
  await grantIfMissing(wc, publicClient, await wc.read.MINTER_ROLE(), process.env.MINTER_ADDRESS || deployerAddress, 'MINTER_ROLE')
  await grantIfMissing(wc, publicClient, await wc.read.DIRECTOR_ROLE(), process.env.DIRECTOR_ADDRESS || deployerAddress, 'DIRECTOR_ROLE')
  await grantIfMissing(wc, publicClient, await wc.read.PAUSER_ROLE(), process.env.PAUSER_ADDRESS || deployerAddress, 'PAUSER_ROLE')

  // 5. Configurar roles do RedemptionManager via variaveis de ambiente (padrao: deployer)
  await grantIfMissing(rm, publicClient, await rm.read.CONFIRMER_ROLE(), process.env.CONFIRMER_ADDRESS || deployerAddress, 'CONFIRMER_ROLE')
  await grantIfMissing(rm, publicClient, await rm.read.MANAGER_ROLE(), process.env.MANAGER_ADDRESS || deployerAddress, 'MANAGER_ROLE')

  // 6. Exportar enderecos para addresses.json (ignorado pelo Git)
  const chainId = await publicClient.getChainId()
  const deployedAddresses = {
    WydenCoin: wc.address,
    RedemptionManager: rm.address,
    network: networkName,
    chainId: chainId.toString(),
    updatedAt: new Date().toISOString()
  }

  const outputPath = path.join(import.meta.dirname, '..', 'addresses.json')
  fs.writeFileSync(outputPath, JSON.stringify(deployedAddresses, null, 2))
  console.log(`[OK] Enderecos gravados em: ${outputPath}`)
  console.log('\nDeploy finalizado com sucesso!')
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
