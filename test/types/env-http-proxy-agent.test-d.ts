import { Duplex, Readable, Writable } from 'stream'
import { expectAssignable, expectNotAssignable } from 'tsd'
import { URL } from 'url'
import { EnvHttpProxyAgent, ProxyAgent, setGlobalDispatcher, getGlobalDispatcher, Dispatcher, Pool } from '../..'

expectAssignable<EnvHttpProxyAgent>(new EnvHttpProxyAgent())
expectAssignable<EnvHttpProxyAgent>(new EnvHttpProxyAgent({ httpProxy: 'http://localhost:8080', httpsProxy: 'http://localhost:8443', noProxy: 'localhost' }))

// ProxyAgent options, except `uri`, are accepted
expectAssignable<EnvHttpProxyAgent.Options>({ requestTls: { ca: [''], key: '', cert: '', servername: '', rejectUnauthorized: false } })
expectAssignable<EnvHttpProxyAgent.Options>({ proxyTls: { ca: [''], key: '', cert: '', servername: '', rejectUnauthorized: false } })
expectAssignable<EnvHttpProxyAgent.Options>({ auth: 'dXNlcjpwYXNz' })
expectAssignable<EnvHttpProxyAgent.Options>({ headers: { 'x-custom': 'value' } })
expectAssignable<EnvHttpProxyAgent.Options>({ proxyTunnel: false })
expectAssignable<EnvHttpProxyAgent.Options>({ clientFactory: (origin: URL, opts: object) => new Pool(origin, opts) })
expectAssignable<EnvHttpProxyAgent>(new EnvHttpProxyAgent({
  httpProxy: 'http://localhost:8080',
  httpsProxy: 'http://localhost:8443',
  noProxy: 'localhost',
  connections: 1,
  connect: { rejectUnauthorized: false },
  requestTls: { servername: '' },
  proxyTls: { servername: '' },
  token: 'Bearer token',
  headers: { 'x-custom': 'value' }
}))

// `uri` is required by ProxyAgent but not accepted by EnvHttpProxyAgent,
// which takes the proxy from httpProxy, httpsProxy or the environment
expectNotAssignable<ProxyAgent.Options>({ token: 'Bearer token' })
expectAssignable<EnvHttpProxyAgent.Options>({ token: 'Bearer token' })
expectNotAssignable<EnvHttpProxyAgent.Options>({ uri: 'http://localhost:8080' })

// the ProxyAgent options keep their types
expectNotAssignable<EnvHttpProxyAgent.Options>({ requestTls: 'invalid' })
expectNotAssignable<EnvHttpProxyAgent.Options>({ token: 1 })

{
  const agent = new EnvHttpProxyAgent()
  expectAssignable<void>(setGlobalDispatcher(agent))
  expectAssignable<EnvHttpProxyAgent>(getGlobalDispatcher())

  // request
  expectAssignable<Promise<Dispatcher.ResponseData>>(agent.request({ origin: '', path: '', method: 'GET' }))
  expectAssignable<Promise<Dispatcher.ResponseData>>(agent.request({ origin: '', path: '', method: 'GET', onInfo: ((info) => {}) }))
  expectAssignable<Promise<Dispatcher.ResponseData>>(agent.request({ origin: new URL('http://localhost'), path: '', method: 'GET' }))
  expectAssignable<void>(agent.request({ origin: '', path: '', method: 'GET' }, (err, data) => {
    expectAssignable<Error | null>(err)
    expectAssignable<Dispatcher.ResponseData>(data)
  }))
  expectAssignable<void>(agent.request({ origin: new URL('http://localhost'), path: '', method: 'GET' }, (err, data) => {
    expectAssignable<Error | null>(err)
    expectAssignable<Dispatcher.ResponseData>(data)
  }))

  // stream
  expectAssignable<Promise<Dispatcher.StreamData>>(agent.stream({ origin: '', path: '', method: 'GET' }, data => {
    expectAssignable<Dispatcher.StreamFactoryData>(data)
    return new Writable()
  }))
  expectAssignable<Promise<Dispatcher.StreamData>>(agent.stream({ origin: '', path: '', method: 'GET', onInfo: ((info) => {}) }, data => {
    expectAssignable<Dispatcher.StreamFactoryData>(data)
    return new Writable()
  }))
  expectAssignable<Promise<Dispatcher.StreamData>>(agent.stream({ origin: new URL('http://localhost'), path: '', method: 'GET' }, data => {
    expectAssignable<Dispatcher.StreamFactoryData>(data)
    return new Writable()
  }))
  expectAssignable<void>(agent.stream(
    { origin: '', path: '', method: 'GET' },
    data => {
      expectAssignable<Dispatcher.StreamFactoryData>(data)
      return new Writable()
    },
    (err, data) => {
      expectAssignable<Error | null>(err)
      expectAssignable<Dispatcher.StreamData>(data)
    }
  ))
  expectAssignable<void>(agent.stream(
    { origin: new URL('http://localhost'), path: '', method: 'GET' },
    data => {
      expectAssignable<Dispatcher.StreamFactoryData>(data)
      return new Writable()
    },
    (err, data) => {
      expectAssignable<Error | null>(err)
      expectAssignable<Dispatcher.StreamData>(data)
    }
  ))

  // pipeline
  expectAssignable<Duplex>(agent.pipeline({ origin: '', path: '', method: 'GET' }, data => {
    expectAssignable<Dispatcher.PipelineHandlerData>(data)
    return new Readable()
  }))
  expectAssignable<Duplex>(agent.pipeline({ origin: '', path: '', method: 'GET', onInfo: ((info) => {}) }, data => {
    expectAssignable<Dispatcher.PipelineHandlerData>(data)
    return new Readable()
  }))
  expectAssignable<Duplex>(agent.pipeline({ origin: new URL('http://localhost'), path: '', method: 'GET' }, data => {
    expectAssignable<Dispatcher.PipelineHandlerData>(data)
    return new Readable()
  }))

  // upgrade
  expectAssignable<Promise<Dispatcher.UpgradeData>>(agent.upgrade({ path: '' }))
  expectAssignable<void>(agent.upgrade({ path: '' }, (err, data) => {
    expectAssignable<Error | null>(err)
    expectAssignable<Dispatcher.UpgradeData>(data)
  }))

  // connect
  expectAssignable<Promise<Dispatcher.ConnectData>>(agent.connect({ origin: '', path: '' }))
  expectAssignable<Promise<Dispatcher.ConnectData>>(agent.connect({ origin: new URL('http://localhost'), path: '' }))
  expectAssignable<void>(agent.connect({ origin: '', path: '' }, (err, data) => {
    expectAssignable<Error | null>(err)
    expectAssignable<Dispatcher.ConnectData>(data)
  }))
  expectAssignable<void>(agent.connect({ origin: new URL('http://localhost'), path: '' }, (err, data) => {
    expectAssignable<Error | null>(err)
    expectAssignable<Dispatcher.ConnectData>(data)
  }))

  // dispatch
  expectAssignable<boolean>(agent.dispatch({ origin: '', path: '', method: 'GET' }, {}))
  expectAssignable<boolean>(agent.dispatch({ origin: '', path: '', method: 'GET', maxRedirections: 1 }, {}))

  // close
  expectAssignable<Promise<void>>(agent.close())
  expectAssignable<void>(agent.close(() => {}))

  // destroy
  expectAssignable<Promise<void>>(agent.destroy())
  expectAssignable<Promise<void>>(agent.destroy(new Error()))
  expectAssignable<Promise<void>>(agent.destroy(null))
  expectAssignable<void>(agent.destroy(() => {}))
  expectAssignable<void>(agent.destroy(new Error(), () => {}))
  expectAssignable<void>(agent.destroy(null, () => {}))
}
