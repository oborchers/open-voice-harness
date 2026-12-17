export const telemetryRecords = {
  traces: {
    traceId: '0123456789abcdef0123456789abcdef',
    spanId: '0123456789abcdef',
    name: 'synthetic.tool',
    kind: 1,
    startTimeUnixNano: '1797508800000000000',
    endTimeUnixNano: '1797508800125000000',
    attributes: [],
    status: { code: 2 },
  },
  logs: {
    timeUnixNano: '1797508800125000000',
    severityNumber: 17,
    severityText: 'ERROR',
    body: { stringValue: 'Synthetic tool failure' },
  },
  metrics: {
    name: 'synthetic.tool.count',
    unit: '1',
    sum: {
      aggregationTemporality: 2,
      isMonotonic: true,
      dataPoints: [
        {
          startTimeUnixNano: '1797508800000000000',
          timeUnixNano: '1797508800125000000',
          asInt: '1',
        },
      ],
    },
  },
} as const;
