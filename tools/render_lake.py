"""湖边的晚风 · original 24-bar piano miniature in D major, 3/4.

Run with Python, numpy, miniaudio and lameenc. Pass a directory containing
Tone.js Salamander MP3 notes (Fs2..A5, minor thirds, Ds/Fs for sharps).
Salamander Grand Piano V3, Alexander Holm, CC BY 3.0
https://github.com/sfzinstruments/SalamanderGrandPiano
https://tonejs.github.io/audio/salamander/ · https://creativecommons.org/licenses/by/3.0/
Samples repitched, filtered and mixed with original stereo reverb.
"""
import sys
from pathlib import Path
import numpy as np
import miniaudio
import lameenc

rate=44100
rng=np.random.default_rng(42)
notes={}
for pitch in range(42,82,3):
    name={0:"C",3:"Ds",6:"Fs",9:"A"}[pitch%12]+str(pitch//12-1)
    file=Path(sys.argv[1])/(name+".mp3")
    a=np.array(miniaudio.decode_file(str(file),nchannels=1,sample_rate=rate,
                 output_format=miniaudio.SampleFormat.FLOAT32).samples)
    notes[pitch]=a/max(np.abs(a))

# Root, two inner voices, and (onset, pitch, duration) phrases.
score=[
 (50,57,64,[(.55,66,1.4),(2,69,.9)]),
 (45,57,61,[(0,76,1.7),(1.85,74,1.1)]),
 (47,54,62,[(0,73,1),(1,71,2.4)]),
 (43,55,59,[(1.48,69,.45),(2,66,.95)]),
 (42,57,62,[(0,64,1),(1,66,1.7)]),
 (43,50,59,[(0,67,2),(2.15,71,.7)]),
 (40,52,59,[(0,69,1.4),(1.5,67,.5),(2,64,.9)]),
 (45,52,61,[(0,62,2.1)]),
 (50,57,66,[(.5,69,.52),(1,74,1.4),(2.5,76,.42)]),
 (49,57,64,[(0,78,1.85),(2,76,.8)]),
 (47,54,62,[(0,74,1.4),(1.48,73,.48),(2,71,1)]),
 (43,55,62,[(0,69,2.6)]),
 (40,55,59,[(.52,67,.52),(1,71,.95),(2,74,1)]),
 (42,54,61,[(0,73,1.96),(2,69,.93)]),
 (43,55,62,[(0,71,1),(1,69,.5),(1.5,67,1.3)]),
 (45,52,61,[(0,64,1.6)]),
 (50,57,64,[(.55,66,1.45),(2,69,.95)]),
 (45,57,61,[(0,76,1.45),(1.55,74,.43),(2,73,.93)]),
 (47,54,62,[(0,71,2.4)]),
 (43,55,59,[(0,67,1),(1,66,1.65)]),
 (40,52,59,[(.5,64,.58),(1.15,67,1.72)]),
 (45,52,62,[(0,69,1.44),(1.55,67,.46),(2,64,1)]),
 (50,57,61,[(0,66,1.85),(2,64,.95)]),
 (38,57,66,[(.65,62,4.25),(1.02,74,3.7)])]
mix=np.zeros((rate*110,2),dtype=np.float32)
def play(start,midi,seconds,gain):
    sample=min(notes,key=lambda p:abs(p-midi))
    a=notes[sample]
    pos=np.arange(int(rate*(seconds+.7)))*2**((midi-sample)/12)
    y=np.interp(pos,np.arange(len(a)),a,right=0)
    y[-int(rate*.7):]*=np.linspace(1,0,int(rate*.7))**2
    y[:180]*=np.linspace(0,1,180)
    pan=np.clip((midi-60)/70,-.3,.3)
    i=int((start+rng.normal(0,.011))*rate)
    mix[i:i+len(y)]+=y[:,None]*np.array([1-pan,1+pan])*gain*rng.uniform(.91,1.05)
t=.45
for bar,(bass,inner,top,melody) in enumerate(score):
    beat=60/(49+2*np.sin(bar*.68)-(3 if bar in (7,15,21) else 7 if bar>=22 else 0))
    intensity=(.77 if bar<8 else .94 if bar<16 else .72 if bar<22 else .56)
    play(t,bass,beat*2.94,.36*intensity)
    if bar not in (7,15):
        play(t+beat*(.47 if bar%3 else .77),inner,beat*1.98,.26*intensity)
    play(t+beat*(1.02 if bar%2 else 1.3),top,beat*1.46,.22*intensity)
    for on,p,duration in melody:
        play(t+on*beat,p,duration*beat,intensity*(.73 if duration>=1 else .52))
    t+=3*beat+(.28 if bar in (7,15,22) else 0)

mix=mix[:int((t+5)*rate)]
# Stereo room impulse with early reflections and a diffuse, decaying tail.
for ch in (0,1):
    time=np.arange(rate*3)/rate
    ir=rng.normal(size=len(time))*np.exp(-time*3.25)*.0033
    ir[:int(rate*.032)]=0
    for delay,amp in [(.036,.12),(.064,.09),(.099,.055)]:
        ir[int(rate*(delay+.007*ch))]+=amp
    n=1<<(len(mix)+len(ir)).bit_length()
    wet=np.fft.irfft(np.fft.rfft(mix[:,ch],n)*np.fft.rfft(ir,n),n)
    mix[:,ch]+=wet[:len(mix)]
enc=lameenc.Encoder()
enc.set_bit_rate(192)
enc.set_in_sample_rate(rate)
enc.set_channels(2)
enc.set_quality(2)
pcm=(mix*(28600/np.abs(mix).max())).astype('<i2')
out=Path(__file__).resolve().parents[1]/'campus/web/lake.mp3'
out.write_bytes(enc.encode(pcm.tobytes())+enc.flush())
print(out.name, len(pcm)/rate, np.max(np.abs(pcm)), np.sqrt(np.mean((pcm/32768.)**2)))
