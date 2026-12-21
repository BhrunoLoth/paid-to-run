# Clause template: tying a services contract to a paid-to-run agreement

A starting point for the master agreement a software house and its business client sign alongside the on-chain agreement. **Not legal advice.** Have a lawyer adapt it to your jurisdiction before use. Business-to-business only.

- [English](#english)
- [Português](#português)

---

## English

**Clause X. Milestone payments through a paid-to-run agreement**

**X.1 The on-chain agreement.** The parties adopt the paid-to-run smart contract deployed on the Stellar network at address `[CONTRACT ID]` (the "Agreement") to hold and release the payments for the milestones in Annex A. The Vendor's address is `[G…]`, the Client's address is `[G…]`, and the payment token is `[USDC / token contract ID]`. Each party declares that it controls its own address. The Client's on-chain `accept` confirms the same terms as Annex A.

**X.2 Price and means of payment.** The price of each milestone is set in Annex A in `[BRL / USD / EUR]`. The token is only the means of payment. Each milestone is paid by depositing the token amount registered in the Agreement, calculated at `[rate and source]` on the date of signature. Network fees are borne by whoever sends each transaction.

**X.3 Deposit and delivery.** The Client deposits each milestone into the Agreement by its due date. The Vendor delivers each milestone and records the hash of the delivered version (commit, build or archive) in the Agreement. The recorded hash is the reference of what was delivered and when.

**X.4 Review and acceptance.** After both the delivery and the deposit are recorded, the Client has the review window in Annex A to approve the delivery by its hash or to contest it in the Agreement. If the window ends without approval or dispute, the delivery is accepted and the deposit is released to the Vendor.

**X.5 Disputes and mediator.**
- **Mediator named:** the parties appoint `[name, CNPJ/registration, Stellar address]` as mediator. The mediator decides contested milestones based on `[the proposal, the deliverables, the written exchanges]`, and their decision on how to split the deposit is final between the parties for that milestone. The mediator's fee is `[amount]`, paid by `[the losing party / both in equal parts]`.
- **No mediator:** the parties may sign any split together in the Agreement.
- **No decision:** if no agreement or decision is recorded within `[30 days without a mediator / 60 days with a mediator]` of the dispute, the deposit is split in equal parts, as executed by the Agreement.

**X.6 Software access.** The delivered software consults the Agreement for each module:
- An unpaid module enters a grace period of `[N days]` after its due date, and then read-only mode. Paying the overdue milestone restores normal use immediately.
- A milestone split by timeout keeps its module read-only.
- Read-only mode **never** deletes, encrypts or withholds the Client's data. Reading and exporting always work.
- Only the overdue module is restricted. Work the Vendor delivered after its own deadline never restricts the Client.

**X.7 Perpetual license.** When every milestone of a module has been paid to the Vendor in full, the Client receives a perpetual license to that module, under the scope set in `[clause on intellectual property]`.

**X.8 Refund.** If the Vendor records no delivery by the delivery deadline in Annex A, the Client may withdraw the deposit for that milestone from the Agreement.

**X.9 Precedence.**
- The Agreement governs the custody and movement of the deposits.
- This contract governs everything else: the scope, quality, intellectual property and liability.
- Nothing in this clause waives either party's right to go to `[court / arbitration chamber]` over the merits. Any amount decided there is settled between the parties outside the Agreement.

**X.10 Third-party risks.** The parties acknowledge that the token's issuer may freeze accounts or reverse funds, and that payouts the Agreement cannot send stay in the Agreement until withdrawn. No personal data is recorded on chain, only addresses, amounts, dates and hashes.

---

## Português

**Cláusula X. Pagamento por etapas através de um acordo paid-to-run**

**X.1 O acordo on-chain.** As partes adotam o contrato inteligente paid-to-run implantado na rede Stellar no endereço `[ID DO CONTRATO]` (o "Acordo") para custodiar e liberar os pagamentos das etapas do Anexo A. O endereço da CONTRATADA é `[G…]`, o da CONTRATANTE é `[G…]` e o token de pagamento é `[USDC / ID do contrato do token]`. Cada parte declara controlar o próprio endereço. O `accept` da CONTRATANTE no Acordo confirma os mesmos termos do Anexo A.

**X.2 Preço e meio de pagamento.** O preço de cada etapa é fixado no Anexo A em reais (R$). O token é apenas meio de pagamento. Cada etapa é paga pelo depósito da quantidade de token registrada no Acordo, calculada pela `[taxa e fonte]` na data da assinatura. As taxas da rede ficam a cargo de quem envia cada transação.

**X.3 Depósito e entrega.** A CONTRATANTE deposita cada etapa no Acordo até o vencimento. A CONTRATADA entrega cada etapa e registra no Acordo o hash da versão entregue (commit, build ou arquivo). O hash registrado é a referência do que foi entregue e de quando foi entregue.

**X.4 Revisão e aceite.** Depois de registrados a entrega e o depósito, a CONTRATANTE tem a janela de revisão do Anexo A para aprovar a entrega pelo hash ou contestá-la no Acordo. Terminada a janela sem aprovação nem contestação, a entrega considera-se aceita e o depósito é liberado à CONTRATADA.

**X.5 Contestação e mediador.**
- **Com mediador:** as partes nomeiam `[nome, CNPJ, endereço Stellar]` como mediador. O mediador decide as etapas contestadas com base em `[proposta, entregas e comunicações escritas]`, e sua decisão sobre a divisão do depósito é definitiva entre as partes quanto àquela etapa. A remuneração do mediador é `[valor]`, paga `[pela parte vencida / pelas duas partes em partes iguais]`.
- **Sem mediador:** as partes podem assinar juntas qualquer divisão no Acordo.
- **Sem decisão:** se nenhum acordo ou decisão for registrado em `[30 dias sem mediador / 60 dias com mediador]` contados da contestação, o depósito é dividido em partes iguais, conforme executado pelo Acordo.

**X.6 Acesso ao software.** O software entregue consulta o Acordo para cada módulo:
- O módulo não pago entra em carência de `[N dias]` após o vencimento e, depois, em modo somente leitura. O pagamento da etapa em atraso restabelece o uso normal imediatamente.
- A etapa dividida por decurso de prazo mantém seu módulo em somente leitura.
- O modo somente leitura **nunca** apaga, criptografa ou retém os dados da CONTRATANTE. Consulta e exportação funcionam sempre (LGPD, art. 18).
- Só o módulo em atraso é restringido. Entrega feita pela CONTRATADA depois do próprio prazo nunca restringe a CONTRATANTE.

**X.7 Licença perpétua.** Quitadas integralmente à CONTRATADA todas as etapas de um módulo, a CONTRATANTE recebe licença perpétua desse módulo, no escopo definido na `[cláusula de propriedade intelectual]`.

**X.8 Reembolso.** Se a CONTRATADA não registrar entrega até o prazo de entrega do Anexo A, a CONTRATANTE pode retirar do Acordo o depósito daquela etapa.

**X.9 Prevalência.**
- O Acordo rege a custódia e a movimentação dos depósitos.
- Este contrato rege todo o resto: escopo, qualidade, propriedade intelectual e responsabilidades.
- Nada nesta cláusula afasta o direito das partes de levar o mérito a `[foro / câmara de arbitragem]`. Eventual valor decidido ali é acertado entre as partes fora do Acordo.

**X.10 Riscos de terceiros.** As partes reconhecem que o emissor do token pode congelar contas ou reverter fundos, e que pagamentos que o Acordo não conseguir enviar ficam nele até serem sacados. Nenhum dado pessoal é registrado on-chain, apenas endereços, valores, datas e hashes.

---

### Annex A / Anexo A (example / exemplo)

| Milestone / Etapa | Module / Módulo | Price / Preço | Due / Vencimento | Grace / Carência | Deliver by / Entrega até | Review / Revisão |
|---|---|---|---|---|---|---|
| 1 | `inventory` | R$ 10.000 | 2027-02-01 | 5 days / dias | 2027-02-15 | 3 days / dias |
| 2 | `reports` | R$ 20.000 | 2027-03-01 | 5 days / dias | 2027-03-15 | 3 days / dias |
