// ============================================================================
// GESTIÓN DE DEUDA SANKIE — FASE 2 (admin)
// ============================================================================
// Aquí aparecen TODAS las guías extra DHL que Sankie da de alta en su mostrador
// (lo que le debemos). Desde aquí se hace el CORTE: se agrupan las guías
// pendientes, se saldan y el total se abona como SALDO A FAVOR del servicio DHL
// en la cuenta cliente de Sankie (S105), cuando Juan Carlos lo autorice.
//
// La deuda se captura en USD/MXN; la billetera es en MXN, así que si el corte
// incluye guías en USD se pide el tipo de cambio para convertir el abono.
// ============================================================================
import { useEffect, useState, useCallback, useMemo } from 'react';
import {
  Box, Typography, Paper, TextField, Button, Alert, CircularProgress,
  Table, TableHead, TableBody, TableRow, TableCell, Chip, Checkbox,
  Dialog, DialogTitle, DialogContent, DialogActions, InputAdornment, Divider, Tooltip,
} from '@mui/material';
import {
  Refresh as RefreshIcon, Payments as PaymentsIcon,
  CheckCircle as CheckCircleIcon, Cancel as CancelIcon, Visibility as VisibilityIcon,
} from '@mui/icons-material';
import axios from 'axios';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';
const token = () => localStorage.getItem('token') || '';
const auth = () => ({ headers: { Authorization: `Bearer ${token()}` } });

interface Guia {
  id: number; guia_dhl: string; num_cajas: number | null; costo_por_caja: number | null;
  moneda_costo: string; debemos_sankie: number | null; supuesto: number;
  monto_cobrar_cliente: number | null; moneda_cobro: string | null;
  monto_acreditar: number | null; moneda_acreditar: string | null; cn_url: string | null;
  estado: string; revisado_nombre: string | null; revisado: string | null; motivo_rechazo: string | null;
  cliente: string | null; nota: string | null; saldada: boolean; corte_id: number | null;
  registrado: string;
}
interface Total { moneda: string; total: number; guias: number; }
interface Corte {
  id: number; num_guias: number; total_usd: number; total_mxn: number;
  tipo_cambio: number | null; total_abonado_mxn: number; autorizado_por: string;
  nota: string | null; fecha: string;
}

const SUPUESTO_LABEL: Record<number, string> = {
  1: 'Todo pagado en China',
  2: 'Flete pagado (cobrar liberación)',
  3: 'Cobrar todo',
  4: 'Flete pagado + acreditar ganancia Sankie',
};
const fmt = (n: number | null | undefined, cur = '') =>
  `${cur ? cur + ' ' : ''}${(Number(n) || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// Lo que una guía aporta a un bucket de moneda: costo por cajas + ganancia a
// acreditar (supuesto 4), cada uno en SU moneda.
const aporte = (g: Guia, mon: 'USD' | 'MXN') => {
  let s = 0;
  if (g.debemos_sankie != null && (g.moneda_costo || 'USD') === mon) s += Number(g.debemos_sankie) || 0;
  if (g.monto_acreditar != null && (g.moneda_acreditar || 'USD') === mon) s += Number(g.monto_acreditar) || 0;
  return s;
};
const tieneSaldo = (g: Guia) => g.debemos_sankie != null || g.monto_acreditar != null;

export default function SankieDebtPage() {
  const [loading, setLoading] = useState(true);
  const [guias, setGuias] = useState<Guia[]>([]);
  const [totales, setTotales] = useState<Total[]>([]);
  const [cortes, setCortes] = useState<Corte[]>([]);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');

  const [sel, setSel] = useState<Set<number>>(new Set());
  const [corteOpen, setCorteOpen] = useState(false);
  const [tc, setTc] = useState('');
  const [autorizo, setAutorizo] = useState('');
  const [nota, setNota] = useState('');
  const [busy, setBusy] = useState(false);

  const porRevisar = useMemo(() => guias.filter(g => !g.saldada && g.estado === 'pendiente'), [guias]);
  const rechazadas = useMemo(() => guias.filter(g => !g.saldada && g.estado === 'rechazada'), [guias]);
  const pendientes = useMemo(() => guias.filter(g => !g.saldada && g.estado === 'aceptada' && tieneSaldo(g)), [guias]);
  const saldadas = useMemo(() => guias.filter(g => g.saldada), [guias]);
  const [rechazoOpen, setRechazoOpen] = useState<Guia | null>(null);
  const [motivoRechazo, setMotivoRechazo] = useState('');
  const [revisando, setRevisando] = useState<number | null>(null);

  const cargar = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [dRes, cRes] = await Promise.all([
        axios.get(`${API_URL}/api/sankie/dhl-deuda`, auth()),
        axios.get(`${API_URL}/api/sankie/dhl-deuda/cortes`, auth()).catch(() => ({ data: { cortes: [] } })),
      ]);
      const gs: Guia[] = dRes.data?.guias || [];
      setGuias(gs);
      setTotales(dRes.data?.totales || []);
      setCortes(cRes.data?.cortes || []);
      // Por default, todas las aceptadas con saldo seleccionadas para el corte.
      setSel(new Set(gs.filter(g => !g.saldada && g.estado === 'aceptada' && tieneSaldo(g)).map(g => g.id)));
    } catch (e: any) {
      setError(e?.response?.data?.error || 'No pude cargar la deuda de Sankie.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { cargar(); }, [cargar]);

  const toggle = (id: number) => {
    setSel(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  };
  const toggleAll = () => {
    setSel(prev => prev.size === pendientes.length ? new Set() : new Set(pendientes.map(g => g.id)));
  };

  const seleccionadas = useMemo(() => pendientes.filter(g => sel.has(g.id)), [pendientes, sel]);
  const subUsd = useMemo(() => seleccionadas.reduce((s, g) => s + aporte(g, 'USD'), 0), [seleccionadas]);
  const subMxn = useMemo(() => seleccionadas.reduce((s, g) => s + aporte(g, 'MXN'), 0), [seleccionadas]);
  const tcNum = Number(tc) || 0;
  const abonoPreview = subMxn + (subUsd > 0 ? subUsd * tcNum : 0);

  const revisar = async (g: Guia, estado: 'aceptada' | 'rechazada', motivo?: string) => {
    setRevisando(g.id); setError(''); setOk('');
    try {
      await axios.patch(`${API_URL}/api/sankie/dhl-deuda/${g.id}/revision`, { estado, motivo }, auth());
      setOk(estado === 'aceptada' ? `Guía ${g.guia_dhl} aceptada.` : `Guía ${g.guia_dhl} rechazada.`);
      setRechazoOpen(null); setMotivoRechazo('');
      await cargar();
    } catch (e: any) {
      setError(e?.response?.data?.error || 'No pude guardar la revisión.');
    } finally {
      setRevisando(null);
    }
  };

  const hacerCorte = async () => {
    setBusy(true); setError(''); setOk('');
    try {
      const body: any = { ids: Array.from(sel), autorizado_por: autorizo.trim(), nota: nota.trim() || undefined };
      if (subUsd > 0) body.tipo_cambio = tcNum;
      const r = await axios.post(`${API_URL}/api/sankie/dhl-deuda/corte`, body, auth());
      setOk(r.data?.mensaje || 'Corte realizado.');
      setCorteOpen(false); setTc(''); setAutorizo(''); setNota('');
      await cargar();
    } catch (e: any) {
      setError(e?.response?.data?.error || 'No pude hacer el corte.');
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <Box sx={{ display: 'flex', justifyContent: 'center', p: 6 }}><CircularProgress /></Box>;

  return (
    <Box>
      {/* Encabezado */}
      <Paper sx={{ p: 2.5, mb: 2, borderLeft: '4px solid #C0392B' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
          <PaymentsIcon sx={{ color: '#C0392B' }} />
          <Box sx={{ flex: 1, minWidth: 240 }}>
            <Typography sx={{ fontWeight: 700, fontSize: 18 }}>Gestión de deuda Sankie</Typography>
            <Typography variant="body2" color="text.secondary">
              Guías extra DHL que da de alta Sankie. El corte salda las pendientes y abona el total
              al saldo a favor DHL de la cuenta de Sankie (S105).
            </Typography>
          </Box>
          <Button startIcon={<RefreshIcon />} onClick={cargar} size="small">Actualizar</Button>
        </Box>
      </Paper>

      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>{error}</Alert>}
      {ok && <Alert severity="success" sx={{ mb: 2 }} onClose={() => setOk('')}>{ok}</Alert>}

      {/* Totales pendientes (lo que le debemos) */}
      <Box sx={{ display: 'flex', gap: 2, mb: 2, flexWrap: 'wrap' }}>
        {totales.length === 0 && <Chip label="Sin deuda pendiente" color="success" />}
        {totales.map(t => (
          <Paper key={t.moneda} sx={{ p: 2, minWidth: 200, bgcolor: '#FFF4F2' }}>
            <Typography variant="caption" color="text.secondary">LE DEBEMOS ({t.moneda})</Typography>
            <Typography sx={{ fontWeight: 800, fontSize: 22, color: '#C0392B' }}>{fmt(t.total, t.moneda)}</Typography>
            <Typography variant="caption" color="text.secondary">{t.guias} guía(s) pendiente(s)</Typography>
          </Paper>
        ))}
      </Box>

      {/* Por revisar — Leidy/JC aceptan o rechazan lo que sube Sankie */}
      <Paper sx={{ p: 2, mb: 3, borderLeft: '4px solid #ED6C02' }}>
        <Typography sx={{ fontWeight: 700, mb: 1 }}>
          Por revisar ({porRevisar.length})
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          Lo que subió Sankie y aún no se valida. Solo lo que aceptes entra al corte.
        </Typography>
        {porRevisar.length === 0 ? (
          <Alert severity="success">No hay capturas por revisar.</Alert>
        ) : (
          <Box sx={{ overflowX: 'auto' }}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Guía DHL</TableCell>
                  <TableCell>Supuesto</TableCell>
                  <TableCell align="right">Le debemos</TableCell>
                  <TableCell align="right">Acreditar</TableCell>
                  <TableCell>CN</TableCell>
                  <TableCell>Cliente</TableCell>
                  <TableCell>Registrada</TableCell>
                  <TableCell align="center">Revisión</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {porRevisar.map(g => (
                  <TableRow key={g.id} hover>
                    <TableCell sx={{ fontWeight: 600 }}>{g.guia_dhl}</TableCell>
                    <TableCell>
                      <Tooltip title={SUPUESTO_LABEL[g.supuesto] || ''}>
                        <Chip size="small" label={`S${g.supuesto}`} />
                      </Tooltip>
                    </TableCell>
                    <TableCell align="right">{g.debemos_sankie != null ? fmt(g.debemos_sankie, g.moneda_costo) : '—'}</TableCell>
                    <TableCell align="right">{g.monto_acreditar != null ? fmt(g.monto_acreditar, g.moneda_acreditar || 'USD') : '—'}</TableCell>
                    <TableCell>
                      {g.cn_url
                        ? <Tooltip title="Ver CN"><Button size="small" startIcon={<VisibilityIcon />} href={g.cn_url} target="_blank" rel="noopener">CN</Button></Tooltip>
                        : '—'}
                    </TableCell>
                    <TableCell>{g.cliente || '—'}</TableCell>
                    <TableCell>{g.registrado}</TableCell>
                    <TableCell align="center">
                      <Box sx={{ display: 'flex', gap: 1, justifyContent: 'center' }}>
                        <Button
                          size="small" variant="contained" color="success"
                          startIcon={<CheckCircleIcon />} disabled={revisando === g.id}
                          onClick={() => revisar(g, 'aceptada')}
                        >Aceptar</Button>
                        <Button
                          size="small" variant="outlined" color="error"
                          startIcon={<CancelIcon />} disabled={revisando === g.id}
                          onClick={() => { setRechazoOpen(g); setMotivoRechazo(''); }}
                        >Rechazar</Button>
                      </Box>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Box>
        )}
        {rechazadas.length > 0 && (
          <Box sx={{ mt: 2 }}>
            <Typography variant="body2" sx={{ fontWeight: 700, color: '#C62828', mb: 0.5 }}>
              Rechazadas ({rechazadas.length})
            </Typography>
            {rechazadas.map(g => (
              <Typography key={g.id} variant="caption" display="block" color="text.secondary">
                {g.guia_dhl} — {g.motivo_rechazo || 'sin motivo'}{g.revisado_nombre ? ` (${g.revisado_nombre})` : ''}
              </Typography>
            ))}
          </Box>
        )}
      </Paper>

      {/* Guías pendientes */}
      <Paper sx={{ p: 2, mb: 3 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1, flexWrap: 'wrap', gap: 1 }}>
          <Typography sx={{ fontWeight: 700 }}>Pendientes por cortar ({pendientes.length})</Typography>
          <Button
            variant="contained"
            color="error"
            startIcon={<PaymentsIcon />}
            disabled={sel.size === 0}
            onClick={() => setCorteOpen(true)}
          >
            Hacer corte y abonar ({sel.size})
          </Button>
        </Box>
        {pendientes.length === 0 ? (
          <Alert severity="info">No hay guías pendientes por cortar.</Alert>
        ) : (
          <Box sx={{ overflowX: 'auto' }}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell padding="checkbox">
                    <Checkbox
                      checked={sel.size === pendientes.length && pendientes.length > 0}
                      indeterminate={sel.size > 0 && sel.size < pendientes.length}
                      onChange={toggleAll}
                    />
                  </TableCell>
                  <TableCell>Guía DHL</TableCell>
                  <TableCell align="right">Cajas</TableCell>
                  <TableCell align="right">Costo/caja</TableCell>
                  <TableCell align="right">Le debemos</TableCell>
                  <TableCell align="right">Acreditar (S4)</TableCell>
                  <TableCell>Supuesto</TableCell>
                  <TableCell>Cliente</TableCell>
                  <TableCell>Registrada</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {pendientes.map(g => (
                  <TableRow key={g.id} hover selected={sel.has(g.id)}>
                    <TableCell padding="checkbox">
                      <Checkbox checked={sel.has(g.id)} onChange={() => toggle(g.id)} />
                    </TableCell>
                    <TableCell sx={{ fontWeight: 600 }}>{g.guia_dhl}</TableCell>
                    <TableCell align="right">{g.num_cajas ?? '—'}</TableCell>
                    <TableCell align="right">{g.costo_por_caja != null ? fmt(g.costo_por_caja, g.moneda_costo) : '—'}</TableCell>
                    <TableCell align="right" sx={{ fontWeight: 700 }}>{g.debemos_sankie != null ? fmt(g.debemos_sankie, g.moneda_costo) : '—'}</TableCell>
                    <TableCell align="right" sx={{ fontWeight: 700, color: '#6A1B9A' }}>{g.monto_acreditar != null ? fmt(g.monto_acreditar, g.moneda_acreditar || 'USD') : '—'}</TableCell>
                    <TableCell>
                      <Tooltip title={SUPUESTO_LABEL[g.supuesto] || ''}>
                        <Chip size="small" label={`S${g.supuesto}`} />
                      </Tooltip>
                    </TableCell>
                    <TableCell>{g.cliente || '—'}</TableCell>
                    <TableCell>{g.registrado}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Box>
        )}
      </Paper>

      {/* Historial de cortes */}
      <Paper sx={{ p: 2, mb: 3 }}>
        <Typography sx={{ fontWeight: 700, mb: 1 }}>Cortes realizados ({cortes.length})</Typography>
        {cortes.length === 0 ? (
          <Typography variant="body2" color="text.secondary">Aún no hay cortes.</Typography>
        ) : (
          <Box sx={{ overflowX: 'auto' }}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>#</TableCell>
                  <TableCell>Fecha</TableCell>
                  <TableCell align="right">Guías</TableCell>
                  <TableCell align="right">USD</TableCell>
                  <TableCell align="right">MXN</TableCell>
                  <TableCell align="right">T.C.</TableCell>
                  <TableCell align="right">Abonado (MXN)</TableCell>
                  <TableCell>Autorizó</TableCell>
                  <TableCell>Nota</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {cortes.map(c => (
                  <TableRow key={c.id} hover>
                    <TableCell>{c.id}</TableCell>
                    <TableCell>{c.fecha}</TableCell>
                    <TableCell align="right">{c.num_guias}</TableCell>
                    <TableCell align="right">{Number(c.total_usd) > 0 ? fmt(c.total_usd) : '—'}</TableCell>
                    <TableCell align="right">{Number(c.total_mxn) > 0 ? fmt(c.total_mxn) : '—'}</TableCell>
                    <TableCell align="right">{c.tipo_cambio != null ? Number(c.tipo_cambio).toFixed(4) : '—'}</TableCell>
                    <TableCell align="right" sx={{ fontWeight: 700, color: '#2E7D32' }}>{fmt(c.total_abonado_mxn)}</TableCell>
                    <TableCell>{c.autorizado_por}</TableCell>
                    <TableCell>{c.nota || '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Box>
        )}
      </Paper>

      {/* Guías ya saldadas */}
      {saldadas.length > 0 && (
        <Paper sx={{ p: 2, mb: 3, opacity: 0.9 }}>
          <Typography sx={{ fontWeight: 700, mb: 1 }}>Guías ya saldadas ({saldadas.length})</Typography>
          <Box sx={{ overflowX: 'auto' }}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Guía DHL</TableCell>
                  <TableCell align="right">Le debíamos</TableCell>
                  <TableCell>Cliente</TableCell>
                  <TableCell align="right">Corte #</TableCell>
                  <TableCell>Registrada</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {saldadas.map(g => (
                  <TableRow key={g.id}>
                    <TableCell>{g.guia_dhl}</TableCell>
                    <TableCell align="right">{fmt(g.debemos_sankie, g.moneda_costo)}</TableCell>
                    <TableCell>{g.cliente || '—'}</TableCell>
                    <TableCell align="right">{g.corte_id ?? '—'}</TableCell>
                    <TableCell>{g.registrado}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Box>
        </Paper>
      )}

      {/* Diálogo de rechazo */}
      <Dialog open={!!rechazoOpen} onClose={() => revisando == null && setRechazoOpen(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Rechazar guía {rechazoOpen?.guia_dhl}</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            No entrará al corte. Escribe por qué la rechazas (lo verá el mostrador de Sankie).
          </Typography>
          <TextField
            label="Motivo del rechazo"
            value={motivoRechazo}
            onChange={e => setMotivoRechazo(e.target.value)}
            fullWidth size="small" multiline minRows={2} autoFocus
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRechazoOpen(null)} disabled={revisando != null}>Cancelar</Button>
          <Button
            variant="contained" color="error"
            disabled={revisando != null || !motivoRechazo.trim()}
            onClick={() => rechazoOpen && revisar(rechazoOpen, 'rechazada', motivoRechazo.trim())}
          >
            {revisando != null ? 'Guardando…' : 'Rechazar'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Diálogo de corte */}
      <Dialog open={corteOpen} onClose={() => !busy && setCorteOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Corte y abono a Sankie (S105)</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Se saldarán {sel.size} guía(s) y se abonará el total como saldo a favor DHL en la cuenta de Sankie (S105).
          </Typography>
          <Box sx={{ display: 'flex', gap: 2, mb: 2, flexWrap: 'wrap' }}>
            <Chip label={`USD ${fmt(subUsd)}`} color={subUsd > 0 ? 'warning' : 'default'} />
            <Chip label={`MXN ${fmt(subMxn)}`} color={subMxn > 0 ? 'info' : 'default'} />
          </Box>
          {subUsd > 0 && (
            <TextField
              label="Tipo de cambio USD→MXN"
              value={tc}
              onChange={e => setTc(e.target.value.replace(/[^0-9.]/g, ''))}
              fullWidth size="small" sx={{ mb: 2 }}
              InputProps={{ startAdornment: <InputAdornment position="start">$</InputAdornment> }}
              helperText="Obligatorio: el saldo a favor es en MXN."
            />
          )}
          <TextField
            label="¿Quién autorizó? (p. ej. Juan Carlos)"
            value={autorizo}
            onChange={e => setAutorizo(e.target.value)}
            fullWidth size="small" sx={{ mb: 2 }}
            required
          />
          <TextField
            label="Nota (opcional)"
            value={nota}
            onChange={e => setNota(e.target.value)}
            fullWidth size="small" multiline minRows={2} sx={{ mb: 2 }}
          />
          <Divider sx={{ my: 1 }} />
          <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <Typography sx={{ fontWeight: 700 }}>Se abonará a S105:</Typography>
            <Typography sx={{ fontWeight: 800, fontSize: 20, color: '#2E7D32' }}>MXN {fmt(abonoPreview)}</Typography>
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCorteOpen(false)} disabled={busy}>Cancelar</Button>
          <Button
            variant="contained" color="error"
            onClick={hacerCorte}
            disabled={busy || sel.size === 0 || !autorizo.trim() || (subUsd > 0 && !(tcNum > 0)) || !(abonoPreview > 0)}
          >
            {busy ? 'Procesando…' : `Confirmar corte y abonar MXN ${fmt(abonoPreview)}`}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
