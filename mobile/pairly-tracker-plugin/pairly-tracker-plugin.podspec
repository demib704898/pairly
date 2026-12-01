Pod::Spec.new do |s|
  s.name             = 'pairly-tracker-plugin'
  s.version          = '1.0.0'
  s.summary          = 'Native background-location plugin for the Pairly iOS app'
  s.license          = 'MIT'
  s.homepage         = 'https://pairly.local'
  s.author           = 'pairly'
  s.source           = { :path => '.' }
  s.ios.deployment_target = '15.0'
  s.dependency 'Capacitor'
  s.swift_version = '5.1'
  s.source_files = 'ios/*.swift'
end
