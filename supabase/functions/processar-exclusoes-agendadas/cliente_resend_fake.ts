// SPDX-FileCopyrightText: Copyright (C) 2026 Aresta Climb Contributors
// SPDX-License-Identifier: MPL-2.0

import {
  construirChaveIdempotenciaExclusao,
  type InterfaceClienteResend,
  type ParametrosEnvioEmailExclusao,
  type ResultadoEnvioEmailResend,
} from "./cliente_resend.ts";

export interface EmailCapturadoResendFake extends ParametrosEnvioEmailExclusao {
  idempotencyKey: string;
}

/**
 * Biblioteca Fake determinística em memória para testar envios do Resend
 * sem tráfego externo e validar idempotência e falhas sem PII.
 */
export class ClienteResendFake implements InterfaceClienteResend {
  public readonly enviados: EmailCapturadoResendFake[] = [];
  public erroSimulado: Error | null = null;

  public enviarEmailConfirmacaoExclusao(
    parametros: ParametrosEnvioEmailExclusao,
  ): Promise<ResultadoEnvioEmailResend> {
    if (this.erroSimulado) {
      return Promise.reject(this.erroSimulado);
    }
    this.enviados.push({
      ...parametros,
      idempotencyKey: construirChaveIdempotenciaExclusao(parametros.userId),
    });
    return Promise.resolve({ id: `resend_fake_${this.enviados.length}` });
  }

  public limpar(): void {
    this.enviados.length = 0;
    this.erroSimulado = null;
  }
}
