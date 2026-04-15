/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { 
  Activity, 
  Settings, 
  Play, 
  Square, 
  Download, 
  Terminal, 
  Cpu, 
  Info,
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Copy,
  Github,
  Zap,
  HelpCircle,
  Thermometer
} from 'lucide-react';
import { 
  LineChart, 
  Line, 
  XAxis, 
  YAxis, 
  CartesianGrid, 
  Tooltip, 
  ResponsiveContainer,
  Legend,
  Brush,
  ReferenceArea
} from 'recharts';
import { motion, AnimatePresence } from 'motion/react';
import { cn } from './lib/utils';
import { TCType, voltsToCelsius, celsiusToKelvin } from './lib/its90';

// --- Types ---

interface Reading {
  timestamp: number;
  ch1: number | null;
  ch2: number | null;
  raw: string;
}

interface Stats {
  min: number;
  max: number;
  avg: number;
  count: number;
}

type ParityType = 'none' | 'even' | 'odd';
type FlowControlMode = 'none' | 'hardware';

// --- Constants ---

const MAX_DATA_POINTS = 1000;
const DEFAULT_BAUD_RATE = 9600;

// --- Components ---

const StatCard = ({ label, value, unit, color }: { label: string, value: string | number, unit?: string, color?: string }) => (
  <div className="bg-[#1A1B1E] border border-[#2C2E33] p-4 rounded-lg">
    <div className="text-[10px] font-mono uppercase tracking-wider text-[#8E9299] mb-1">{label}</div>
    <div className={cn("text-xl font-mono font-medium", color || "text-white")}>
      {value}
      {unit && <span className="text-xs ml-1 opacity-50">{unit}</span>}
    </div>
  </div>
);

export default function App() {
  const [port, setPort] = useState<SerialPort | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isReading, setIsReading] = useState(false);
  const [data, setData] = useState<Reading[]>([]);
  const [baudRate, setBaudRate] = useState(DEFAULT_BAUD_RATE);
  const [dataBits, setDataBits] = useState<8 | 7>(8);
  const [stopBits, setStopBits] = useState<1 | 2>(1);
  const [parity, setParity] = useState<ParityType>('none');
  const [flowControl, setFlowControl] = useState<FlowControlMode>('none');
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'plot' | 'temp' | 'python' | 'raw'>('plot');
  const [isDemoMode, setIsDemoMode] = useState(false);
  const [isSequentialMode, setIsSequentialMode] = useState(false);
  const [isPollingMode, setIsPollingMode] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [pollingInterval, setPollingInterval] = useState(2.0);
  const [samplingInterval, setSamplingInterval] = useState(0); // 0 = as fast as possible
  const [samplingUnit, setSamplingUnit] = useState<'seconds' | 'minutes'>('seconds');
  
  const [tcType, setTcType] = useState<TCType>('NONE');
  const [tempUnit, setTempUnit] = useState<'C' | 'K'>('C');
  const [cjcTemp, setCjcTemp] = useState(0);
  const [isReadingActive, setIsReadingActive] = useState(false);
  
  const readerRef = useRef<ReadableStreamDefaultReader<string> | null>(null);
  const readableStreamClosedRef = useRef<Promise<void> | null>(null);
  const dataRef = useRef<Reading[]>([]);
  const lastChannelRef = useRef<1 | 2>(2); // Start at 2 so first sequential is 1
  const pendingChannelRef = useRef<1 | 2 | null>(null);
  const lastSampleTimeRef = useRef<number>(0);
  const demoIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const pollingTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Stats calculation
  const stats = useMemo(() => {
    const ch1Values = data.map(d => d.ch1).filter((v): v is number => v !== null);
    const ch2Values = data.map(d => d.ch2).filter((v): v is number => v !== null);

    const calc = (vals: number[]): Stats => {
      if (vals.length === 0) return { min: 0, max: 0, avg: 0, count: 0 };
      const min = Math.min(...vals);
      const max = Math.max(...vals);
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      return { min, max, avg, count: vals.length };
    };

    return {
      ch1: calc(ch1Values),
      ch2: calc(ch2Values)
    };
  }, [data]);

  // Polling Loop
  useEffect(() => {
    if (isPollingMode && port && !isPaused && !isDemoMode) {
      const poll = async () => {
        try {
          // Poll Channel 1
          pendingChannelRef.current = 1;
          await writeToSerial('SENS:CHAN 1');
          await new Promise(r => setTimeout(r, 100)); // Settling time
          await writeToSerial('READ?');
          
          await new Promise(r => setTimeout(r, 500)); // Wait between channels
          
          // Poll Channel 2
          pendingChannelRef.current = 2;
          await writeToSerial('SENS:CHAN 2');
          await new Promise(r => setTimeout(r, 100)); // Settling time
          await writeToSerial('READ?');
        } catch (err) {
          console.error('Polling error:', err);
        }
        
        pollingTimeoutRef.current = setTimeout(poll, pollingInterval * 1000);
      };

      poll();
    } else {
      if (pollingTimeoutRef.current) clearTimeout(pollingTimeoutRef.current);
    }
    return () => {
      if (pollingTimeoutRef.current) clearTimeout(pollingTimeoutRef.current);
    };
  }, [isPollingMode, port, isPaused, isDemoMode, pollingInterval]);

  // Demo Mode Logic
  useEffect(() => {
    if (isDemoMode) {
      demoIntervalRef.current = setInterval(() => {
        const nowTime = Date.now();
        const intervalMs = samplingUnit === 'seconds' ? samplingInterval * 1000 : samplingInterval * 60000;
        
        // If sampling interval is set, only update at that rate
        if (samplingInterval > 0 && nowTime - lastSampleTimeRef.current < intervalMs) {
          return;
        }

        const t = nowTime / 1000;
        const newReading: Reading = {
          timestamp: nowTime,
          ch1: Math.sin(t) * 0.001 + (Math.random() * 0.0001),
          ch2: Math.cos(t * 0.8) * 0.0008 + (Math.random() * 0.0001),
          raw: `DEMO: ${Math.sin(t).toFixed(6)}, ${Math.cos(t * 0.8).toFixed(6)}`
        };
        dataRef.current = [...dataRef.current, newReading].slice(-MAX_DATA_POINTS);
        setData([...dataRef.current]);
        lastSampleTimeRef.current = nowTime;
      }, samplingInterval > 0 ? 100 : 200); // Check frequently if interval is set
    } else {
      if (demoIntervalRef.current) clearInterval(demoIntervalRef.current);
      if (!port && !isPollingMode) {
        dataRef.current = [];
        setData([]);
      }
    }
    return () => {
      if (demoIntervalRef.current) clearInterval(demoIntervalRef.current);
    };
  }, [isDemoMode, port, isPollingMode]);

  const writeToSerial = async (command: string) => {
    if (!port || !port.writable) return;
    const writer = port.writable.getWriter();
    const encoder = new TextEncoder();
    await writer.write(encoder.encode(command + '\n'));
    writer.releaseLock();
  };

  const connect = async () => {
    setError(null);
    setIsConnecting(true);
    try {
      // @ts-ignore - Web Serial API might not be in types yet
      const selectedPort = await navigator.serial.requestPort();
      await selectedPort.open({ 
        baudRate,
        dataBits,
        stopBits,
        parity,
        flowControl,
        bufferSize: 16384 // Increase buffer size to prevent overruns
      });
      setPort(selectedPort);
      // Removed auto-start reading
    } catch (err) {
      console.error(err);
      setError(err instanceof Error ? err.message : 'Failed to connect to serial port');
    } finally {
      setIsConnecting(false);
    }
  };

  const disconnect = async () => {
    setIsReading(false);
    setIsReadingActive(false);
    setIsPollingMode(false);
    
    try {
      if (readerRef.current) {
        await readerRef.current.cancel();
        // Wait for the stream to actually close and release locks
        if (readableStreamClosedRef.current) {
          await readableStreamClosedRef.current.catch(() => {});
          readableStreamClosedRef.current = null;
        }
        readerRef.current = null;
      }
      
      if (port) {
        await port.close();
        setPort(null);
      }
    } catch (err) {
      console.error('Error during disconnect:', err);
      // If we failed to close, at least clear the port so user can try again
      setPort(null);
    }
  };

  const toggleReading = async () => {
    if (!port) return;
    
    if (isReadingActive) {
      setIsReadingActive(false);
      if (readerRef.current) {
        await readerRef.current.cancel();
        if (readableStreamClosedRef.current) {
          await readableStreamClosedRef.current.catch(() => {});
          readableStreamClosedRef.current = null;
        }
        readerRef.current = null;
      }
      setIsReading(false);
    } else {
      setIsReadingActive(true);
      startReading(port);
    }
  };

  const startReading = async (activePort: SerialPort) => {
    setIsReading(true);
    const textDecoder = new TextDecoderStream();
    const readableStreamClosed = activePort.readable!.pipeTo(textDecoder.writable);
    readableStreamClosedRef.current = readableStreamClosed;
    const reader = textDecoder.readable.getReader();
    readerRef.current = reader;

    try {
      let buffer = '';
      let lastUpdate = 0;
      
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        
        buffer += value;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';

        let hasNewData = false;
        for (const line of lines) {
          if (!line.trim()) continue;
          
          const numbers = line.match(/[+-]?\d*\.?\d+(?:[eE][+-]?\d+)?/g);
          
          if (numbers && numbers.length > 0) {
            let ch1: number | null = null;
            let ch2: number | null = null;

            if (numbers.length >= 2) {
              ch1 = parseFloat(numbers[0]);
              ch2 = parseFloat(numbers[1]);
            } else {
              const val = parseFloat(numbers[0]);
              if (line.includes('1:') || line.toLowerCase().includes('ch1')) {
                ch1 = val;
              } else if (line.includes('2:') || line.toLowerCase().includes('ch2')) {
                ch2 = val;
              } else if (isPollingMode && pendingChannelRef.current) {
                if (pendingChannelRef.current === 1) ch1 = val;
                else ch2 = val;
                pendingChannelRef.current = null;
              } else if (isSequentialMode) {
                if (lastChannelRef.current === 2) {
                  ch1 = val;
                  lastChannelRef.current = 1;
                } else {
                  ch2 = val;
                  lastChannelRef.current = 2;
                }
              } else {
                ch1 = val;
              }
            }

            const newReading: Reading = {
              timestamp: Date.now(),
              ch1,
              ch2: ch2 !== null && !isNaN(ch2) ? ch2 : null,
              raw: line
            };

            if (!isPaused) {
              // Check sampling interval
              const nowTime = Date.now();
              const intervalMs = samplingUnit === 'seconds' ? samplingInterval * 1000 : samplingInterval * 60000;
              
              if (samplingInterval === 0 || nowTime - lastSampleTimeRef.current >= intervalMs) {
                // If sequential or polling, we might want to merge with previous reading to keep plot smooth
                if ((isSequentialMode || isPollingMode) && dataRef.current.length > 0) {
                  const last = dataRef.current[dataRef.current.length - 1];
                  if (ch1 === null) newReading.ch1 = last.ch1;
                  if (ch2 === null) newReading.ch2 = last.ch2;
                }

                dataRef.current = [...dataRef.current, newReading].slice(-MAX_DATA_POINTS);
                hasNewData = true;
                lastSampleTimeRef.current = nowTime;
              }
            }
          }
        }

        // Throttle UI updates to max 10Hz to save CPU and prevent buffer lag
        const now = Date.now();
        if (hasNewData && now - lastUpdate > 100) {
          setData([...dataRef.current]);
          lastUpdate = now;
        }
      }
    } catch (err) {
      console.error('Read error:', err);
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes('parity')) {
        const suggestion = parity === 'none' ? 'HP DEFAULT (7E1)' : 'PC DEFAULT (8N1)';
        setError(`Parity Error: The meter and app settings don't match. The meter is likely sending data with ${parity === 'none' ? 'EVEN' : 'NO'} parity.`);
      } else if (msg.toLowerCase().includes('framing')) {
        setError('Framing Error: Serial timing mismatch. This usually means the Baud Rate is wrong or the number of Stop Bits is incorrect.');
      } else if (msg.toLowerCase().includes('overrun')) {
        setError('Buffer Overrun: The computer is receiving data faster than it can process. Try a lower Baud Rate (e.g., 4800) or check for electrical noise on the cable.');
      } else {
        setError(`Connection lost: ${msg}`);
      }
    } finally {
      setIsReading(false);
      if (readerRef.current) {
        try {
          reader.releaseLock();
        } catch (e) {
          // Ignore if already released
        }
        readerRef.current = null;
      }
      try {
        await readableStreamClosed;
      } catch (e) {
        // Ignore errors from closing the stream
      }
    }
  };

  const exportCSV = () => {
    const headers = ['Timestamp', 'Channel 1 (V)', 'Channel 2 (V)'];
    if (tcType !== 'NONE') {
      headers.push(`Ch1 Temp (${tempUnit})`, `Ch2 Temp (${tempUnit})`);
    }
    headers.push('Raw');

    const rows = data.map(d => {
      const row = [
        new Date(d.timestamp).toISOString(),
        d.ch1 ?? '',
        d.ch2 ?? ''
      ];

      if (tcType !== 'NONE') {
        const c1 = d.ch1 !== null ? voltsToCelsius(d.ch1, tcType) : null;
        const c2 = d.ch2 !== null ? voltsToCelsius(d.ch2, tcType) : null;
        
        const t1 = c1 !== null ? (tempUnit === 'C' ? c1 + cjcTemp : celsiusToKelvin(c1 + cjcTemp)) : '';
        const t2 = c2 !== null ? (tempUnit === 'C' ? c2 + cjcTemp : celsiusToKelvin(c2 + cjcTemp)) : '';
        
        row.push(t1, t2);
      }

      row.push(d.raw);
      return row;
    });
    
    const csvContent = [headers, ...rows].map(e => e.join(",")).join("\n");
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.setAttribute("href", url);
    link.setAttribute("download", `hp34420a_data_${Date.now()}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const pythonCode = `
import serial
import matplotlib.pyplot as plt
from matplotlib.animation import FuncAnimation
import time

# Configuration
PORT = 'COM3'  # Change to your port (e.g., '/dev/ttyUSB0' on Linux)
BAUD = ${baudRate}
MAX_POINTS = ${MAX_DATA_POINTS}
SAMPLING_INTERVAL = ${samplingUnit === 'seconds' ? samplingInterval : samplingInterval * 60} # seconds

# Initialize Serial
ser = serial.Serial(PORT, BAUD, timeout=1)

# Data storage
x_data = []
ch1_data = []
ch2_data = []
last_sample_time = 0

fig, ax = plt.subplots(figsize=(10, 6))
line1, = ax.plot([], [], label='Channel 1', color='red')
line2, = ax.plot([], [], label='Channel 2', color='cyan')
ax.legend()
ax.set_title('HP 34420A Real-Time Readings')
ax.set_xlabel('Time (s)')
ax.set_ylabel('Reading')
ax.grid(True, linestyle='--', alpha=0.6)

def init():
    ax.set_xlim(0, MAX_POINTS)
    ax.set_ylim(-1, 1) # Adjust based on expected range
    return line1, line2

def update(frame):
    global last_sample_time
    if ser.in_waiting:
        line = ser.readline().decode('ascii').strip()
        if not line:
            return line1, line2
            
        now = time.time()
        if now - last_sample_time < SAMPLING_INTERVAL:
            return line1, line2
            
        last_sample_time = now
        
        if line:
            parts = line.split(',')
            try:
                val1 = float(parts[0])
                ch1_data.append(val1)
                if len(parts) > 1:
                    val2 = float(parts[1])
                    ch2_data.append(val2)
                
                if len(ch1_data) > MAX_POINTS:
                    ch1_data.pop(0)
                    if ch2_data: ch2_data.pop(0)
                
                line1.set_data(range(len(ch1_data)), ch1_data)
                if ch2_data:
                    line2.set_data(range(len(ch2_data)), ch2_data)
                
                # Auto-scale Y axis
                all_vals = ch1_data + ch2_data
                if all_vals:
                    ax.set_ylim(min(all_vals) * 0.9, max(all_vals) * 1.1)
                    
            except ValueError:
                pass
                
    return line1, line2

ani = FuncAnimation(fig, update, frames=None, init_func=init, blit=True, interval=100)
plt.show()

# Close serial on exit
# ser.close()
  `.trim();

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
  };

  const applyHP7E1 = () => {
    setBaudRate(9600);
    setDataBits(7);
    setParity('even');
    setStopBits(1);
    setFlowControl('none');
    setError(null);
  };

  const apply8N1 = () => {
    setBaudRate(9600);
    setDataBits(8);
    setParity('none');
    setStopBits(1);
    setFlowControl('none');
    setError(null);
  };

  const enableDualChannel = () => {
    setIsSequentialMode(true);
    setIsPollingMode(false);
    // If we're connected, try to send setup commands
    if (port) {
      writeToSerial('CONF:VOLT:DC (@1,2)');
      writeToSerial('ROUT:SCAN (@1,2)');
      writeToSerial('SENS:CHAN 1');
    }
  };

  return (
    <div className="min-h-screen bg-[#0F1115] text-[#E6E6E6] font-sans selection:bg-[#FF4444]/30">
      {/* Header */}
      <header className="border-bottom border-[#2C2E33] bg-[#151619] px-6 py-4 flex items-center justify-between sticky top-0 z-50">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-[#FF4444] rounded flex items-center justify-center shadow-[0_0_15px_rgba(255,68,68,0.3)]">
            <Cpu className="text-white w-6 h-6" />
          </div>
          <div>
            <h1 className="text-lg font-mono font-bold tracking-tight text-white uppercase">HP 34420A</h1>
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-mono text-[#8E9299] uppercase tracking-widest">Nano-Volt / Micro-Ohm Meter</span>
              <div className={cn(
                "w-1.5 h-1.5 rounded-full animate-pulse",
                isReadingActive ? "bg-green-500 shadow-[0_0_8px_rgba(34,197,94,0.6)]" : "bg-red-500"
              )} />
            </div>
          </div>
        </div>

        <div className="flex items-center gap-4">
          <button 
            onClick={() => setIsDemoMode(!isDemoMode)}
            className={cn(
              "flex items-center gap-2 px-3 py-1.5 rounded-md text-[10px] font-mono font-bold transition-all border",
              isDemoMode 
                ? "bg-amber-500/10 border-amber-500/50 text-amber-500" 
                : "bg-[#1A1B1E] border-[#2C2E33] text-[#8E9299] hover:text-[#E6E6E6]"
            )}
          >
            <Activity className={cn("w-3.5 h-3.5", isDemoMode && "animate-pulse")} />
            DEMO MODE {isDemoMode ? 'ON' : 'OFF'}
          </button>

          <button 
            onClick={() => setIsSequentialMode(!isSequentialMode)}
            className={cn(
              "flex items-center gap-2 px-3 py-1.5 rounded-md text-[10px] font-mono font-bold transition-all border",
              isSequentialMode 
                ? "bg-cyan-500/10 border-cyan-500/50 text-cyan-500" 
                : "bg-[#1A1B1E] border-[#2C2E33] text-[#8E9299] hover:text-[#E6E6E6]"
            )}
            title="Use when meter alternates Ch1/Ch2 on separate lines"
          >
            <ChevronRight className={cn("w-3.5 h-3.5", isSequentialMode && "rotate-90 transition-transform")} />
            SEQUENTIAL {isSequentialMode ? 'ON' : 'OFF'}
          </button>

          <button 
            onClick={() => setIsPollingMode(!isPollingMode)}
            className={cn(
              "flex items-center gap-2 px-3 py-1.5 rounded-md text-[10px] font-mono font-bold transition-all border",
              isPollingMode 
                ? "bg-purple-500/10 border-purple-500/50 text-purple-500" 
                : "bg-[#1A1B1E] border-[#2C2E33] text-[#8E9299] hover:text-[#E6E6E6]"
            )}
            title="App commands the meter to switch channels (Command Mode)"
          >
            <Zap className={cn("w-3.5 h-3.5", isPollingMode && "animate-pulse")} />
            POLLING {isPollingMode ? 'ON' : 'OFF'}
          </button>

          {isPollingMode && (
            <div className="flex items-center gap-2 bg-[#1A1B1E] border border-[#2C2E33] rounded-md px-3 py-1.5">
              <span className="text-[10px] font-mono text-[#8E9299]">POLL:</span>
              <input 
                type="number" 
                value={pollingInterval}
                onChange={(e) => setPollingInterval(parseFloat(e.target.value))}
                className="w-12 bg-transparent text-[10px] font-mono text-white outline-none"
                step="0.1"
                min="0.5"
              />
              <span className="text-[10px] font-mono text-[#8E9299]">s</span>
            </div>
          )}

          <div className="flex items-center gap-2 bg-[#1A1B1E] border border-[#2C2E33] rounded-md px-3 py-1.5">
            <span className="text-[10px] font-mono text-[#8E9299]">RECORD EVERY:</span>
            <input 
              type="number" 
              value={samplingInterval}
              onChange={(e) => setSamplingInterval(parseFloat(e.target.value))}
              className="w-12 bg-transparent text-[10px] font-mono text-white outline-none"
              step={samplingUnit === 'seconds' ? "1" : "0.1"}
              min="0"
            />
            <select 
              value={samplingUnit}
              onChange={(e) => setSamplingUnit(e.target.value as 'seconds' | 'minutes')}
              className="bg-transparent text-[10px] font-mono text-white outline-none cursor-pointer"
            >
              <option value="seconds" className="bg-[#1A1B1E]">SEC</option>
              <option value="minutes" className="bg-[#1A1B1E]">MIN</option>
            </select>
            {samplingInterval === 0 && <span className="text-[9px] text-cyan-500/60 font-mono ml-1">MAX</span>}
          </div>

          <div className="flex items-center gap-2 bg-[#1A1B1E] border border-[#2C2E33] rounded-md px-3 py-1.5">
            <Settings className="w-4 h-4 text-[#8E9299]" />
            <select 
              onChange={(e) => {
                if (e.target.value === '7E1') applyHP7E1();
                else if (e.target.value === '8N1') apply8N1();
                else if (e.target.value === 'DUAL') enableDualChannel();
              }}
              disabled={!!port}
              className="bg-transparent text-[10px] font-mono outline-none cursor-pointer disabled:opacity-50"
            >
              <option value="" className="bg-[#1A1B1E]">PRESETS</option>
              <option value="8N1" className="bg-[#1A1B1E]">9600 8N1 (PC DEFAULT)</option>
              <option value="7E1" className="bg-[#1A1B1E]">9600 7E1 (HP DEFAULT)</option>
              <option value="DUAL" className="bg-[#1A1B1E]">DUAL CHANNEL SETUP</option>
            </select>
            <div className="w-px h-3 bg-[#2C2E33] mx-1" />
            <select 
              value={baudRate} 
              onChange={(e) => setBaudRate(Number(e.target.value))}
              disabled={!!port}
              className="bg-transparent text-[10px] font-mono outline-none cursor-pointer disabled:opacity-50"
            >
              <option value="" className="bg-[#1A1B1E]" disabled>BAUD RATE</option>
              {[4800, 9600, 19200].map(rate => (
                <option key={rate} value={rate} className="bg-[#1A1B1E]">{rate} BAUD</option>
              ))}
            </select>
            <div className="w-px h-3 bg-[#2C2E33] mx-1" />
            <select 
              value={dataBits} 
              onChange={(e) => setDataBits(Number(e.target.value) as 8 | 7)}
              disabled={!!port}
              className="bg-transparent text-[10px] font-mono outline-none cursor-pointer disabled:opacity-50"
            >
              <option value={8} className="bg-[#1A1B1E]">8 BITS</option>
              <option value={7} className="bg-[#1A1B1E]">7 BITS</option>
            </select>
            <div className="w-px h-3 bg-[#2C2E33] mx-1" />
            <select 
              value={parity} 
              onChange={(e) => setParity(e.target.value as ParityType)}
              disabled={!!port}
              className="bg-transparent text-[10px] font-mono outline-none cursor-pointer disabled:opacity-50"
            >
              <option value="none" className="bg-[#1A1B1E]">NONE</option>
              <option value="even" className="bg-[#1A1B1E]">EVEN</option>
              <option value="odd" className="bg-[#1A1B1E]">ODD</option>
            </select>
            <div className="w-px h-3 bg-[#2C2E33] mx-1" />
            <select 
              value={stopBits} 
              onChange={(e) => setStopBits(Number(e.target.value) as 1 | 2)}
              disabled={!!port}
              className="bg-transparent text-[10px] font-mono outline-none cursor-pointer disabled:opacity-50"
            >
              <option value={1} className="bg-[#1A1B1E]">1 STOP</option>
              <option value={2} className="bg-[#1A1B1E]">2 STOP</option>
            </select>
            <div className="w-px h-3 bg-[#2C2E33] mx-1" />
            <select 
              value={flowControl} 
              onChange={(e) => setFlowControl(e.target.value as FlowControlMode)}
              disabled={!!port}
              className="bg-transparent text-[10px] font-mono outline-none cursor-pointer disabled:opacity-50"
            >
              <option value="none" className="bg-[#1A1B1E]">NO FLOW</option>
              <option value="hardware" className="bg-[#1A1B1E]">HARDWARE</option>
            </select>
          </div>

          {port && (
            <button 
              onClick={toggleReading}
              className={cn(
                "flex items-center gap-2 px-4 py-2 rounded-md text-sm font-bold transition-colors",
                isReadingActive 
                  ? "bg-amber-500 text-white hover:bg-amber-600" 
                  : "bg-green-500 text-white hover:bg-green-600"
              )}
            >
              {isReadingActive ? <Square className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current" />}
              {isReadingActive ? 'STOP READING' : 'START READING'}
            </button>
          )}

          {!port ? (
            <button 
              onClick={connect}
              disabled={isConnecting}
              className="flex items-center gap-2 bg-white text-black px-4 py-2 rounded-md text-sm font-bold hover:bg-[#E6E6E6] transition-colors disabled:opacity-50"
            >
              {isConnecting ? <Activity className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4 fill-current" />}
              CONNECT DEVICE
            </button>
          ) : (
            <button 
              onClick={disconnect}
              className="flex items-center gap-2 bg-[#FF4444] text-white px-4 py-2 rounded-md text-sm font-bold hover:bg-[#FF6666] transition-colors"
            >
              <Square className="w-4 h-4 fill-current" />
              DISCONNECT
            </button>
          )}
        </div>
      </header>

      <main className="p-6 max-w-[1400px] mx-auto grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Left Sidebar - Stats & Controls */}
        <div className="lg:col-span-1 flex flex-col gap-6">
          {/* Connection Status */}
          <section className="bg-[#151619] border border-[#2C2E33] rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-bottom border-[#2C2E33] flex items-center justify-between bg-[#1A1B1E]">
              <span className="text-[10px] font-mono font-bold text-[#8E9299] uppercase tracking-widest">Device Status</span>
              {port ? <CheckCircle2 className="w-4 h-4 text-green-500" /> : <AlertCircle className="w-4 h-4 text-[#8E9299]" />}
            </div>
            <div className="p-4 space-y-4">
              {error && (
                <div className="bg-red-500/10 border border-red-500/20 p-4 rounded-lg space-y-4">
                  <div className="flex gap-3">
                    <AlertCircle className="w-5 h-5 text-red-500 shrink-0" />
                    <div className="space-y-1">
                      <p className="text-xs text-red-200 font-bold">COMMUNICATION ERROR</p>
                      <p className="text-[10px] text-red-300/80 leading-relaxed">{error}</p>
                    </div>
                  </div>
                  
                  <div className="grid grid-cols-2 gap-2 p-2 bg-black/40 rounded border border-white/5">
                    <div className="space-y-1">
                      <p className="text-[9px] text-[#8E9299] uppercase font-bold">Current App Settings</p>
                      <p className="text-[10px] text-white font-mono">{baudRate} {dataBits}{parity.charAt(0).toUpperCase()}{stopBits}</p>
                    </div>
                    <div className="space-y-1">
                      <p className="text-[9px] text-[#8E9299] uppercase font-bold">Suggested Fix</p>
                      <p className="text-[10px] text-green-400 font-mono">9600 7E1 (HP DEFAULT)</p>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2">
                    <button 
                      onClick={parity === 'none' ? applyHP7E1 : apply8N1}
                      className="w-full bg-red-500/20 hover:bg-red-500/30 text-red-400 text-[10px] font-mono font-bold py-2 rounded border border-red-500/30 transition-colors uppercase"
                    >
                      Apply {parity === 'none' ? '7E1 (HP DEFAULT)' : '8N1 (PC DEFAULT)'}
                    </button>
                    <p className="text-[9px] text-[#8E9299] italic text-center">
                      Mismatch detected. Parity errors usually mean the meter is set to "EVEN / 7 BITS" while the app is set to "NONE / 8 BITS".
                    </p>
                  </div>
                </div>
              )}
              
              {!port && !error && (
                <div className="text-center py-4">
                  <Info className="w-8 h-8 text-[#2C2E33] mx-auto mb-2" />
                  <p className="text-xs text-[#8E9299] leading-relaxed">
                    Connect your HP 34420A via RS-232 to begin real-time plotting. Ensure the device is in <b>Talk Only</b> mode.
                  </p>
                </div>
              )}

              {port && (
                <div className="space-y-3">
                  <div className="flex justify-between text-xs font-mono">
                    <span className="text-[#8E9299]">Port:</span>
                    <span className="text-white">Connected</span>
                  </div>
                  <div className="flex justify-between text-xs font-mono">
                    <span className="text-[#8E9299]">Baud Rate:</span>
                    <span className="text-white">{baudRate}</span>
                  </div>
                  <div className="flex justify-between text-xs font-mono">
                    <span className="text-[#8E9299]">Readings:</span>
                    <span className="text-white">{data.length}</span>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Channel 1 Stats */}
          <section className="space-y-3">
            <h3 className="text-[10px] font-mono font-bold text-[#8E9299] uppercase tracking-widest px-1">Channel 1 Statistics</h3>
            <div className="grid grid-cols-1 gap-3">
              <StatCard 
                label={tcType !== 'NONE' ? `Live Temp (${tempUnit})` : "Live Reading"} 
                value={(() => {
                  const last = data.length > 0 ? data[data.length - 1].ch1 : null;
                  if (last === null) return '---';
                  if (tcType === 'NONE') return last.toExponential(6);
                  const c = voltsToCelsius(last, tcType);
                  if (c === null) return 'ERR';
                  const withCjc = c + cjcTemp;
                  return (tempUnit === 'C' ? withCjc : celsiusToKelvin(withCjc)).toFixed(3);
                })()} 
                unit={tcType !== 'NONE' ? (tempUnit === 'C' ? '°C' : 'K') : 'V'}
                color="text-red-500" 
              />
              <div className="grid grid-cols-2 gap-3">
                <StatCard label="Min" value={stats.ch1.min.toExponential(4)} />
                <StatCard label="Max" value={stats.ch1.max.toExponential(4)} />
              </div>
              <StatCard label="Average" value={stats.ch1.avg.toExponential(6)} />
            </div>
          </section>

          {/* Channel 2 Stats */}
          <section className="space-y-3">
            <h3 className="text-[10px] font-mono font-bold text-[#8E9299] uppercase tracking-widest px-1">Channel 2 Statistics</h3>
            {stats.ch2.count > 0 ? (
              <div className="grid grid-cols-1 gap-3">
                <StatCard 
                  label={tcType !== 'NONE' ? `Live Temp (${tempUnit})` : "Live Reading"} 
                  value={(() => {
                    const last = data.length > 0 ? data[data.length - 1].ch2 : null;
                    if (last === null) return '---';
                    if (tcType === 'NONE') return last.toExponential(6);
                    const c = voltsToCelsius(last, tcType);
                    if (c === null) return 'ERR';
                    const withCjc = c + cjcTemp;
                    return (tempUnit === 'C' ? withCjc : celsiusToKelvin(withCjc)).toFixed(3);
                  })()} 
                  unit={tcType !== 'NONE' ? (tempUnit === 'C' ? '°C' : 'K') : 'V'}
                  color="text-cyan-400" 
                />
                <div className="grid grid-cols-2 gap-3">
                  <StatCard label="Min" value={stats.ch2.min.toExponential(4)} />
                  <StatCard label="Max" value={stats.ch2.max.toExponential(4)} />
                </div>
                <StatCard label="Average" value={stats.ch2.avg.toExponential(6)} />
              </div>
            ) : (
              <div className="bg-[#1A1B1E] border border-[#2C2E33] border-dashed p-6 rounded-lg text-center space-y-3">
                <p className="text-[10px] font-mono text-[#8E9299] uppercase tracking-widest leading-relaxed">
                  No Channel 2 data detected
                </p>
                <button 
                  onClick={enableDualChannel}
                  className="text-[9px] font-mono font-bold text-cyan-500 hover:text-cyan-400 underline decoration-cyan-500/30 underline-offset-4 transition-colors"
                >
                  HELP ME ENABLE CHANNEL 2
                </button>
              </div>
            )}
          </section>

          <button 
            onClick={exportCSV}
            disabled={data.length === 0}
            className="w-full flex items-center justify-center gap-2 bg-[#1A1B1E] border border-[#2C2E33] text-white py-3 rounded-lg text-xs font-bold hover:bg-[#2C2E33] transition-colors disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            EXPORT DATA (CSV)
          </button>
        </div>

        {/* Main Content Area */}
        <div className="lg:col-span-3 flex flex-col gap-6">
          {/* Tabs */}
          <div className="flex border-bottom border-[#2C2E33] gap-8">
            <button 
              onClick={() => setActiveTab('plot')}
              className={cn(
                "pb-3 text-xs font-mono font-bold uppercase tracking-widest transition-all relative",
                activeTab === 'plot' ? "text-white" : "text-[#8E9299] hover:text-[#E6E6E6]"
              )}
            >
              Real-Time Plot
              {activeTab === 'plot' && <motion.div layoutId="tab" className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#FF4444]" />}
            </button>
            <button 
              onClick={() => setActiveTab('temp')}
              className={cn(
                "pb-3 text-xs font-mono font-bold uppercase tracking-widest transition-all relative",
                activeTab === 'temp' ? "text-white" : "text-[#8E9299] hover:text-[#E6E6E6]"
              )}
            >
              Temperature (ITS-90)
              {activeTab === 'temp' && <motion.div layoutId="tab" className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#FF4444]" />}
            </button>
            <button 
              onClick={() => setActiveTab('python')}
              className={cn(
                "pb-3 text-xs font-mono font-bold uppercase tracking-widest transition-all relative",
                activeTab === 'python' ? "text-white" : "text-[#8E9299] hover:text-[#E6E6E6]"
              )}
            >
              Python Script
              {activeTab === 'python' && <motion.div layoutId="tab" className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#FF4444]" />}
            </button>
            <button 
              onClick={() => setActiveTab('raw')}
              className={cn(
                "pb-3 text-xs font-mono font-bold uppercase tracking-widest transition-all relative",
                activeTab === 'raw' ? "text-white" : "text-[#8E9299] hover:text-[#E6E6E6]"
              )}
            >
              Raw Terminal
              {activeTab === 'raw' && <motion.div layoutId="tab" className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#FF4444]" />}
            </button>
          </div>

          <div className="flex-1 min-h-[500px] bg-[#151619] border border-[#2C2E33] rounded-xl overflow-hidden relative">
            <AnimatePresence mode="wait">
              {activeTab === 'temp' && (
                <motion.div 
                  key="temp"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  className="w-full h-full p-8 flex flex-col"
                >
                  <div className="flex items-center justify-between mb-8">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 bg-cyan-500/20 rounded flex items-center justify-center">
                        <Thermometer className="w-5 h-5 text-cyan-500" />
                      </div>
                      <h2 className="text-sm font-mono font-bold uppercase tracking-widest">ITS-90 Temperature Conversion</h2>
                    </div>
                    
                    <div className="flex items-center gap-4">
                      <div className="flex items-center gap-2 bg-[#1A1B1E] border border-[#2C2E33] rounded-md px-3 py-1.5">
                        <span className="text-[10px] font-mono text-[#8E9299]">TC TYPE:</span>
                        <select 
                          value={tcType}
                          onChange={(e) => setTcType(e.target.value as TCType)}
                          className="bg-transparent text-[10px] font-mono text-white outline-none cursor-pointer"
                        >
                          <option value="NONE" className="bg-[#1A1B1E]">NONE (VOLTS)</option>
                          <option value="K" className="bg-[#1A1B1E]">TYPE K</option>
                          <option value="J" className="bg-[#1A1B1E]">TYPE J</option>
                          <option value="T" className="bg-[#1A1B1E]">TYPE T</option>
                          <option value="E" className="bg-[#1A1B1E]">TYPE E</option>
                          <option value="N" className="bg-[#1A1B1E]">TYPE N</option>
                          <option value="R" className="bg-[#1A1B1E]">TYPE R</option>
                          <option value="S" className="bg-[#1A1B1E]">TYPE S</option>
                          <option value="B" className="bg-[#1A1B1E]">TYPE B</option>
                        </select>
                      </div>
                      
                      <div className="flex items-center gap-2 bg-[#1A1B1E] border border-[#2C2E33] rounded-md px-3 py-1.5">
                        <span className="text-[10px] font-mono text-[#8E9299]">UNIT:</span>
                        <select 
                          value={tempUnit}
                          onChange={(e) => setTempUnit(e.target.value as 'C' | 'K')}
                          className="bg-transparent text-[10px] font-mono text-white outline-none cursor-pointer"
                        >
                          <option value="C" className="bg-[#1A1B1E]">CELSIUS (°C)</option>
                          <option value="K" className="bg-[#1A1B1E]">KELVIN (K)</option>
                        </select>
                      </div>

                      <div className="flex items-center gap-2 bg-[#1A1B1E] border border-[#2C2E33] rounded-md px-3 py-1.5">
                        <span className="text-[10px] font-mono text-[#8E9299]">CJC (°C):</span>
                        <input 
                          type="number"
                          value={cjcTemp}
                          onChange={(e) => setCjcTemp(parseFloat(e.target.value))}
                          className="w-12 bg-transparent text-[10px] font-mono text-white outline-none"
                          step="0.1"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-8 flex-1">
                    {/* Channel 1 Temperature */}
                    <div className="bg-[#1A1B1E] border border-[#2C2E33] rounded-xl p-8 flex flex-col items-center justify-center text-center space-y-4">
                      <div className="text-[10px] font-mono font-bold text-[#8E9299] uppercase tracking-[0.2em]">Channel 1 Temperature</div>
                      <div className="text-6xl font-mono font-bold text-white tracking-tighter">
                        {(() => {
                          const last = data[data.length - 1];
                          if (!last || last.ch1 === null || tcType === 'NONE') return '---';
                          const c = voltsToCelsius(last.ch1, tcType);
                          if (c === null) return 'ERR';
                          const withCjc = c + cjcTemp;
                          const val = tempUnit === 'C' ? withCjc : celsiusToKelvin(withCjc);
                          return val.toFixed(2);
                        })()}
                        <span className="text-2xl text-[#8E9299] ml-2">{tcType !== 'NONE' ? (tempUnit === 'C' ? '°C' : 'K') : ''}</span>
                      </div>
                      <div className="text-[10px] font-mono text-[#4C4F56]">
                        RAW: {data[data.length - 1]?.ch1?.toExponential(6) ?? '---'} V
                      </div>
                    </div>

                    {/* Channel 2 Temperature */}
                    <div className="bg-[#1A1B1E] border border-[#2C2E33] rounded-xl p-8 flex flex-col items-center justify-center text-center space-y-4">
                      <div className="text-[10px] font-mono font-bold text-[#8E9299] uppercase tracking-[0.2em]">Channel 2 Temperature</div>
                      <div className="text-6xl font-mono font-bold text-white tracking-tighter">
                        {(() => {
                          const last = data[data.length - 1];
                          if (!last || last.ch2 === null || tcType === 'NONE') return '---';
                          const c = voltsToCelsius(last.ch2, tcType);
                          if (c === null) return 'ERR';
                          const withCjc = c + cjcTemp;
                          const val = tempUnit === 'C' ? withCjc : celsiusToKelvin(withCjc);
                          return val.toFixed(2);
                        })()}
                        <span className="text-2xl text-[#8E9299] ml-2">{tcType !== 'NONE' ? (tempUnit === 'C' ? '°C' : 'K') : ''}</span>
                      </div>
                      <div className="text-[10px] font-mono text-[#4C4F56]">
                        RAW: {data[data.length - 1]?.ch2?.toExponential(6) ?? '---'} V
                      </div>
                    </div>
                  </div>

                  <div className="mt-8 p-4 bg-cyan-500/5 border border-cyan-500/10 rounded-lg">
                    <p className="text-[10px] text-cyan-500/80 leading-relaxed italic text-center">
                      Note: ITS-90 conversion assumes a cold junction compensation (CJC) of 0°C. For accurate measurements, ensure the meter's reference junction is properly compensated or use an external ice point.
                    </p>
                  </div>
                </motion.div>
              )}

              {activeTab === 'plot' && (
                <motion.div 
                  key="plot"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  className="w-full h-full p-6 flex flex-col"
                >
                  <div className="flex items-center justify-between mb-6">
                    <div className="flex items-center gap-4">
                      <div className="flex items-center gap-2">
                        <div className="w-3 h-3 rounded-full bg-red-500" />
                        <span className="text-[10px] font-mono text-[#8E9299] uppercase tracking-widest">Channel 1</span>
                      </div>
                      {stats.ch2.count > 0 && (
                        <div className="flex items-center gap-2">
                          <div className="w-3 h-3 rounded-full bg-cyan-400" />
                          <span className="text-[10px] font-mono text-[#8E9299] uppercase tracking-widest">Channel 2</span>
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-4">
                      <button 
                        onClick={() => setIsPaused(!isPaused)}
                        className={cn(
                          "flex items-center gap-2 px-3 py-1 rounded text-[10px] font-mono font-bold transition-all border",
                          isPaused 
                            ? "bg-amber-500/10 border-amber-500/50 text-amber-500" 
                            : "bg-[#1A1B1E] border-[#2C2E33] text-[#8E9299] hover:text-[#E6E6E6]"
                        )}
                      >
                        {isPaused ? <Play className="w-3 h-3 fill-current" /> : <Square className="w-3 h-3 fill-current" />}
                        {isPaused ? 'RESUME' : 'PAUSE'}
                      </button>
                    </div>
                    <div className="text-[10px] font-mono text-[#8E9299] uppercase tracking-widest">
                      Use the slider below to zoom and pan • Displaying last {data.length} / {MAX_DATA_POINTS} points
                    </div>
                  </div>

                  <div className="flex-1 min-h-[400px] select-none relative">
                    {data.length > 0 ? (
                      <ResponsiveContainer width="100%" height={400}>
                        <LineChart data={data} margin={{ top: 5, right: 20, left: 20, bottom: 5 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#2C2E33" vertical={false} />
                          <XAxis 
                            dataKey="timestamp" 
                            type="number"
                            domain={['dataMin', 'dataMax']}
                            hide 
                          />
                          <YAxis 
                            stroke="#8E9299" 
                            fontSize={10} 
                            fontFamily="monospace"
                            tickFormatter={(val) => val.toExponential(2)}
                            domain={['auto', 'auto']}
                          />
                          <Tooltip 
                            contentStyle={{ backgroundColor: '#1A1B1E', border: '1px solid #2C2E33', borderRadius: '8px' }}
                            itemStyle={{ fontSize: '10px', fontFamily: 'monospace' }}
                            labelFormatter={(label) => new Date(label).toLocaleTimeString()}
                          />
                          <Legend verticalAlign="top" height={36}/>
                          <Line 
                            type="monotone" 
                            dataKey="ch1" 
                            stroke="#FF4444" 
                            strokeWidth={2} 
                            dot={false} 
                            isAnimationActive={false}
                            name="Channel 1"
                          />
                          {stats.ch2.count > 0 && (
                            <Line 
                              type="monotone" 
                              dataKey="ch2" 
                              stroke="#22D3EE" 
                              strokeWidth={2} 
                              dot={false} 
                              isAnimationActive={false}
                              name="Channel 2"
                            />
                          )}
                          <Brush 
                            dataKey="timestamp" 
                            height={30} 
                            stroke="#2C2E33" 
                            fill="#1A1B1E"
                            tickFormatter={() => ''}
                          />
                        </LineChart>
                      </ResponsiveContainer>
                    ) : (
                      <div className="absolute inset-0 flex flex-col items-center justify-center text-[#2C2E33]">
                        <Activity className="w-12 h-12 mb-4 opacity-20" />
                        <p className="text-xs font-mono uppercase tracking-[0.2em]">No Data Stream Detected</p>
                        <p className="text-[10px] mt-2 opacity-50">Connect device or enable Demo Mode to start plotting</p>
                      </div>
                    )}
                  </div>
                </motion.div>
              )}

              {activeTab === 'python' && (
                <motion.div 
                  key="python"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  className="w-full h-full p-6 flex flex-col"
                >
                  <div className="flex items-center justify-between mb-4">
                    <div className="flex items-center gap-2">
                      <Terminal className="w-4 h-4 text-[#8E9299]" />
                      <span className="text-[10px] font-mono text-[#8E9299] uppercase tracking-widest">Local Python Script (matplotlib + pyserial)</span>
                    </div>
                    <button 
                      onClick={() => copyToClipboard(pythonCode)}
                      className="flex items-center gap-2 text-[10px] font-mono font-bold text-white bg-[#2C2E33] px-3 py-1 rounded hover:bg-[#3F424A] transition-colors"
                    >
                      <Copy className="w-3 h-3" />
                      COPY CODE
                    </button>
                  </div>
                  <pre className="flex-1 bg-[#0F1115] p-4 rounded-lg overflow-auto font-mono text-xs text-[#8E9299] leading-relaxed border border-[#2C2E33]">
                    {pythonCode}
                  </pre>
                </motion.div>
              )}

              {activeTab === 'raw' && (
                <motion.div 
                  key="raw"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  className="w-full h-full p-6 flex flex-col"
                >
                  <div className="flex items-center gap-2 mb-4">
                    <Activity className="w-4 h-4 text-[#8E9299]" />
                    <span className="text-[10px] font-mono text-[#8E9299] uppercase tracking-widest">Raw Serial Stream</span>
                  </div>
                  <div className="flex-1 bg-[#0F1115] p-4 rounded-lg overflow-auto font-mono text-xs text-green-500/80 leading-relaxed border border-[#2C2E33]">
                    {data.length === 0 ? (
                      <span className="text-[#2C2E33]">Waiting for data...</span>
                    ) : (
                      data.slice(-20).map((d, i) => (
                        <div key={i} className="flex gap-4 border-b border-[#1A1B1E] py-1">
                          <span className="text-[#2C2E33] shrink-0">[{new Date(d.timestamp).toLocaleTimeString()}]</span>
                          <span>{d.raw}</span>
                        </div>
                      ))
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Footer Info */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="bg-[#151619] border border-[#2C2E33] p-4 rounded-xl flex gap-4">
              <div className="w-10 h-10 rounded-full bg-[#1A1B1E] flex items-center justify-center shrink-0">
                <Github className="w-5 h-5 text-[#8E9299]" />
              </div>
              <div>
                <h4 className="text-xs font-bold text-white mb-1">Web Serial API</h4>
                <p className="text-[10px] text-[#8E9299] leading-relaxed">
                  This application uses the browser's native Web Serial API to communicate directly with your hardware. No drivers or local servers required.
                </p>
              </div>
            </div>
            <div className="bg-[#151619] border border-[#2C2E33] p-4 rounded-xl flex gap-4">
              <div className="w-10 h-10 rounded-full bg-[#1A1B1E] flex items-center justify-center shrink-0">
                <Info className="w-5 h-5 text-[#8E9299]" />
              </div>
              <div>
                <h4 className="text-xs font-bold text-white mb-1">Talk Only Mode</h4>
                <p className="text-[10px] text-[#8E9299] leading-relaxed">
                  Ensure your HP 34420A is configured for "Talk Only" mode on the GPIB/Serial menu. The meter will automatically broadcast readings.
                </p>
              </div>
            </div>
          </div>
          {/* Troubleshooting Guide */}
          <section className="bg-[#151619] border border-[#2C2E33] rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-bottom border-[#2C2E33] flex items-center gap-2 bg-[#1A1B1E]">
              <HelpCircle className="w-4 h-4 text-[#8E9299]" />
              <span className="text-[10px] font-mono font-bold text-[#8E9299] uppercase tracking-widest">Troubleshooting Guide</span>
            </div>
            <div className="p-4 space-y-4">
              <div className="space-y-2">
                <h4 className="text-[10px] font-bold text-white uppercase">1. Check Meter Settings</h4>
                <p className="text-[10px] text-[#8E9299] leading-relaxed">
                  On your HP 34420A, press <b>Shift</b> {'->'} <b>Menu</b>. Use the arrow keys to find <b>I/O MENU</b>. Press <b>Down</b>, then find <b>RS-232</b>.
                </p>
                <p className="text-[10px] text-[#8E9299] leading-relaxed">
                  Ensure <b>BAUD RATE</b> is 9600 and <b>PARITY / BITS</b> matches the app (usually <b>EVEN / 7 BITS</b>).
                </p>
              </div>
              
              <div className="p-2 bg-black/40 rounded border border-white/5 space-y-2">
                <p className="text-[9px] text-[#8E9299] uppercase font-bold">Common HP 34420A Configs</p>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[9px] font-mono">
                  <span className="text-[#8E9299]">Baud:</span> <span className="text-white">9600</span>
                  <span className="text-[#8E9299]">Parity:</span> <span className="text-white">Even</span>
                  <span className="text-[#8E9299]">Data Bits:</span> <span className="text-white">7</span>
                  <span className="text-[#8E9299]">Stop Bits:</span> <span className="text-white">1</span>
                </div>
              </div>

              <div className="space-y-2">
                <h4 className="text-[10px] font-bold text-white uppercase">2. Enable Dual Channel</h4>
                <p className="text-[10px] text-[#8E9299] leading-relaxed">
                  Press <b>Shift</b> {'->'} <b>Config</b>. Find <b>SCAN</b> and set to <b>CH 1 & 2</b>.
                </p>
                <p className="text-[10px] text-[#8E9299] leading-relaxed">
                  In the app, enable <b>SEQUENTIAL</b> mode to toggle between readings.
                </p>
              </div>
              <div className="space-y-2">
                <h4 className="text-[10px] font-bold text-white uppercase">3. Set to Talk Only</h4>
                <p className="text-[10px] text-[#8E9299] leading-relaxed">
                  In the <b>I/O MENU</b>, find <b>INTERFACE</b>. Ensure it is set to <b>RS-232</b>. Then find <b>TALK ONLY</b> and set it to <b>ON</b>.
                </p>
              </div>
              <div className="space-y-2">
                <h4 className="text-[10px] font-bold text-white uppercase">4. Cable Check</h4>
                <p className="text-[10px] text-[#8E9299] leading-relaxed">
                  Use a <b>Null Modem</b> cable (or adapter). A standard straight-through serial cable will not work with this meter.
                </p>
              </div>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
