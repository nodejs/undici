import { Socket } from 'node:net'
import { expectAssignable } from 'tsd'
import { DiagnosticsChannel, WebSocket, buildConnector } from '../..'

const request = {
  origin: '',
  completed: true,
  method: 'GET' as const,
  path: '',
  headers: '',
  addHeader: (key: string, value: string) => {
    return request
  }
}

const response = {
  statusCode: 200,
  statusText: 'OK',
  headers: [Buffer.from(''), Buffer.from('')]
}

const connectParams = {
  host: '',
  hostname: '',
  protocol: '',
  port: '',
  servername: ''
}

expectAssignable<DiagnosticsChannel.RequestCreateMessage>({ request })
expectAssignable<DiagnosticsChannel.RequestBodyChunkSentMessage>({ request, chunk: Buffer.from('') })
expectAssignable<DiagnosticsChannel.RequestBodyChunkSentMessage>({ request, chunk: '' })
expectAssignable<DiagnosticsChannel.RequestBodySentMessage>({ request })
expectAssignable<DiagnosticsChannel.RequestHeadersMessage>({
  request,
  response
})
expectAssignable<DiagnosticsChannel.RequestHeadersMessage>({
  request,
  response: {
    statusCode: 200,
    statusText: '',
    headers: { ':protocol': 'websocket' }
  }
})
expectAssignable<DiagnosticsChannel.RequestBodyChunkReceivedMessage>({ request, chunk: Buffer.from('') })
expectAssignable<DiagnosticsChannel.RequestTrailersMessage>({
  request,
  trailers: [Buffer.from(''), Buffer.from('')]
})
expectAssignable<DiagnosticsChannel.RequestErrorMessage>({
  request,
  error: new Error('Error')
})
expectAssignable<DiagnosticsChannel.ClientSendHeadersMessage>({
  request,
  headers: '',
  socket: new Socket()
})
expectAssignable<DiagnosticsChannel.ClientBeforeConnectMessage>({
  connectParams,
  connector: (
    options: buildConnector.Options,
    callback: buildConnector.Callback
  ) => new Socket()
})
expectAssignable<DiagnosticsChannel.ClientConnectedMessage>({
  socket: new Socket(),
  connectParams,
  connector: (
    options: buildConnector.Options,
    callback: buildConnector.Callback
  ) => new Socket()
})
expectAssignable<DiagnosticsChannel.ClientConnectErrorMessage>({
  error: new Error('Error'),
  socket: new Socket(),
  connectParams,
  connector: (
    options: buildConnector.Options,
    callback: buildConnector.Callback
  ) => new Socket()
})

const websocket = new WebSocket('ws://localhost')
expectAssignable<DiagnosticsChannel.WebSocketCreatedMessage>({
  websocket,
  url: 'ws://localhost/'
})
expectAssignable<DiagnosticsChannel.WebSocketHandshakeRequestMessage>({
  websocket,
  request: {
    headers: {
      'sec-websocket-version': '13'
    }
  }
})
expectAssignable<DiagnosticsChannel.WebSocketFrameSentMessage>({
  websocket,
  opcode: 1,
  payloadData: Buffer.from('hello')
})
expectAssignable<DiagnosticsChannel.WebSocketFrameReceivedMessage>({
  websocket,
  opcode: 1,
  payloadData: Buffer.from('hello')
})
expectAssignable<DiagnosticsChannel.WebSocketFrameErrorMessage>({
  websocket,
  error: new Error('Invalid frame')
})
