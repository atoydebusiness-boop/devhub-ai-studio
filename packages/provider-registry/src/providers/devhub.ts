import { openaiCompatible } from './types'

/**
 * DevHub Brasil — passe de acesso a modelos (Claude, GPT e catálogo DevHub) pago em reais.
 * O cliente cola a chave `dh_...` gerada no console; os modelos vêm de `GET /v1/models`.
 */
export default openaiCompatible({
  id: 'devhub',
  name: 'DevHub Brasil',
  availableInEditions: ['global'],
  baseUrl: 'https://api.devhubbrasil.com/v1',
  website: {
    apiKey: 'https://devhubbrasil.com/console',
    docs: 'https://devhubbrasil.com',
    models: 'https://devhubbrasil.com',
    official: 'https://devhubbrasil.com'
  }
})
