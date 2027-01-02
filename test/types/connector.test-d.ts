import { expectAssignable, expectError } from 'tsd'
import { Client, buildConnector } from '../..'
import { TLSSocket } from 'node:tls'
import { Socket } from 'node:net'

const connector = buildConnector({ rejectUnauthorized: false, allowH2: false })
expectAssignable<Client>(new Client('', {
  connect (opts: buildConnector.Options, cb: buildConnector.Callback) {
    connector(opts, (...args) => {
      if (args[0]) {
        return cb(args[0], null)
      }
      if (args[1] instanceof TLSSocket) {
        if (args[1].getPeerCertificate().fingerprint256 !== 'FO:OB:AR') {
          args[1].destroy()
          return cb(new Error('Fingerprint does not match'), null)
        }
      }
      return cb(null, args[1])
    })
  }
}))

expectAssignable<buildConnector.BuildOptions>({
  checkServerIdentity: () => undefined, // Test if ConnectionOptions is assignable
  localPort: 1234, // Test if TcpNetConnectOpts is assignable
  keepAlive: true,
  keepAliveInitialDelay: 12345,
  allowH2: true,
  preferH2: true
})

expectAssignable<buildConnector.Options>({
  protocol: 'http',
  hostname: 'example.com',
  port: '',
  localAddress: '127.0.0.1',
  socketPath: '/var/run/undici.sock',
  httpSocket: new Socket()
})

// Options buildConnector() rejects at runtime must not type check.
expectError<buildConnector.BuildOptions>({ allowHalfOpen: true })
expectError<buildConnector.BuildOptions>({ ALPNProtocols: ['h2'] })
expectError<buildConnector.BuildOptions>({ port: 443 })
expectError<buildConnector.BuildOptions>({ host: 'example.com' })
expectError<buildConnector.BuildOptions>({ socket: new Socket() })
expectError<buildConnector.BuildOptions>({ localAddress: '127.0.0.1' })
